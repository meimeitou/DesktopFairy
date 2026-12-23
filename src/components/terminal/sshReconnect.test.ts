import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { archiveScreen, SshReconnect, type Dial, type SshEnd } from "./sshReconnect";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
function fixture() {
  let n = 0;
  const connect = vi.fn<(_dial: Dial) => Promise<Partial<SshEnd> & {error?:string}>>(async () => ({sessionId:"s"+ ++n}));
  const handlers = {connect, kill:vi.fn(), output:vi.fn(), change:vi.fn(), ready:vi.fn(), end:vi.fn()};
  const driver = new SshReconnect(handlers);
  return {...handlers, driver};
}
test("network loss retries once after each of 2, 5, 10 seconds, then stops", async () => {
  const {driver,connect,change} = fixture();
  await driver.start();
  driver.exit({sessionId:"s1",kind:"network"});
  connect.mockResolvedValue({error:"暂不可达",kind:"network"});
  for (const [i,ms] of [2000,5000,10000].entries()) {
    await tick(ms-1);
    expect(connect).toHaveBeenCalledTimes(i+1);
    await tick(1);
    expect(connect.mock.lastCall![0]).toMatchObject({reason:"auto",previousSessionId:"s1"});
  }
  await tick(60000);
  expect(connect).toHaveBeenCalledTimes(4);
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({phase:"offline"}));
  expect(vi.getTimerCount()).toBe(0);
});
test("short connections share a budget, 30 seconds of stability resets it", async () => {
  const {driver,connect} = fixture();
  await driver.start();
  driver.exit({sessionId:"s1",kind:"network"});
  await tick(2000);
  driver.exit({sessionId:"s2",kind:"network"});
  await tick(4999);
  expect(connect).toHaveBeenCalledTimes(2);
  await tick(30001);
  driver.exit({sessionId:"s3",kind:"network"});
  await tick(2000);
  expect(connect).toHaveBeenCalledTimes(4);
});
test.each(["unknown","remote-exit","local-close","auth","trust","target-changed"] as const)("no timer for %s",async kind => {
  const {driver} = fixture();
  await driver.start();
  driver.exit({sessionId:"s1",kind});
  expect(vi.getTimerCount()).toBe(0);
});
test("a retained tab can start a fresh shell after logout", async () => {
  const {driver,connect} = fixture();
  await driver.start();
  driver.exit({sessionId:"s1",kind:"remote-exit"});
  await driver.start("manual");
  expect(connect.mock.calls[1][0].previousSessionId).toBeUndefined();
});
test("first failure, manual failure and authentication after network loss do not loop",async () => {
  const {driver,connect} = fixture();
  for (const reason of ["initial","manual"] as const) {
    connect.mockResolvedValueOnce({kind:"network",error:"timeout"});
    await driver.start(reason);
    expect(vi.getTimerCount()).toBe(0);
  }
  await driver.start("manual");
  connect.mockResolvedValueOnce({kind:"auth",error:"invalid"});
  driver.exit({sessionId:"s1",kind:"network"});
  await tick(2000);
  expect(vi.getTimerCount()).toBe(0);
});
test("pending cancellation, duplicate click, stale result and tab close", async () => {
  const {driver,connect,kill,ready} = fixture();
  let release!: (r: SshEnd) => void;
  connect.mockImplementationOnce(()=>new Promise(resolve=>{ release=resolve; }));
  const pending = driver.start();
  await driver.start();
  expect(connect).toHaveBeenCalledTimes(1);
  driver.cancel();
  expect(kill).toHaveBeenCalledWith(connect.mock.calls[0][0]);
  await driver.start("manual");
  release({sessionId:"late"});
  await pending;
  expect(ready).toHaveBeenCalledTimes(1);
  driver.exit({sessionId:"s1",kind:"network"});
  driver.dispose();
  await tick(60000);
  expect(connect).toHaveBeenCalledTimes(2);
  expect(kill).toHaveBeenLastCalledWith(expect.objectContaining({forget:true,previousSessionId:"s1"}));
});
test("only buffers frames from this attempt and ignores stale exits",async () => {
  const {driver,connect,end,output} = fixture();
  const pending = driver.start();
  const {attemptId} = connect.mock.calls[0][0];
  driver.output({sessionId:"s1",attemptId:"old",data:"bad"});
  driver.output({sessionId:"s1",attemptId,data:"first"});
  await pending;
  driver.exit({sessionId:"s1",kind:"network"});
  await tick(2000);
  driver.exit({sessionId:"s1",attemptId,kind:"remote-exit"});
  driver.output({sessionId:"s1",attemptId,data:"late"});
  driver.output({sessionId:"s2",data:"current"});
  expect(end).toHaveBeenCalledTimes(1);
  expect(output.mock.calls.map(c=>c[0].data)).toEqual(["first","current"]);
});
test("history is bounded, normal screen only, anchored and redacted", () => {
  const normal = {length:4000,baseY:3980,viewportY:125,getLine:(i:number)=>({
    translateToString:()=>i===125?"password: secret":String(i),
  })};
  const terminal = {rows:20,buffer:{normal}} as unknown as Parameters<typeof archiveScreen>[0];
  const snapshot = archiveScreen(terminal,"s",[]);
  expect(snapshot.lines).toHaveLength(2000);
  expect(snapshot.lines[snapshot.anchor]).toBe("[已隐藏敏感行]");
  expect(snapshot.truncated).toBe(true);
  normal.viewportY=3980;
  normal.getLine=()=>({translateToString:()=>"大".repeat(1000)});
  expect(archiveScreen(terminal,"s",[]).lines.length).toBeLessThanOrEqual(349);
});

test("confirmed restart opens exactly one new shell after the matching exit", async () => {
  const {driver,connect,end,ready} = fixture();
  await driver.start();
  driver.exit({sessionId:"wrong",kind:"manual-reconnect"});
  driver.exit({sessionId:"s1",kind:"manual-reconnect"});
  driver.exit({sessionId:"s1",kind:"manual-reconnect"});
  await tick(0);
  expect(end).toHaveBeenCalledExactlyOnceWith("s1",false);
  expect(connect).toHaveBeenCalledTimes(2);
  expect(connect.mock.lastCall![0]).toMatchObject({previousSessionId:"s1",reason:"manual"});
  expect(ready).toHaveBeenLastCalledWith("s2",true);
});
