const { resolveResourceTarget, snapshot } = require('./resourceTarget.cjs');
const { inspect, registerResourceHandlers } = require('./workspaceResourceService.cjs');
const { resolveAgentEnvironment } = require('./agentEnvironment.cjs');
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const host = { id:'server',user:'dev',name:'app',host:'test',port:22,proxyJump:'' };
const project = { id:'one',kind:'project',hostId:host.id,path:'/app',name:'app',host };
const settings = { sshHosts:[host],workspaceResources:{ projects:[project] } };

it('checks project and host snapshots against the current connection', () => {
  expect(resolveResourceTarget(project,settings)).toMatchObject(project);
  expect(snapshot({...project,host:{ ...host,password:'secret' }}).host.password).toBeUndefined();
  expect(() => resolveResourceTarget({...project,path:'/'},settings)).toThrow();
  expect(() => resolveResourceTarget({...project,hostId:'local',host:null},settings)).toThrow();
  expect(() => resolveResourceTarget({...project,host:{...host,port:2200}},settings)).toThrow();
  expect(() => resolveResourceTarget(project,{sshHosts:[host]})).toThrow();
  expect(() => resolveResourceTarget(project,settings,'ssh_one')).toThrow();
});

it('requires a POSIX project path on SSH even if the client runs on Windows', () => {
  for (const file of ['C:/Users/dev', '\\\\server\\share', undefined]) {
    const bad = { ...project, path:file };
    expect(() => resolveResourceTarget(bad, { ...settings, workspaceResources:{projects:[bad]} })).toThrow('项目');
  }
});

it('keeps Windows folder actions local even when given a valid-looking SSH directory', async () => {
  let request;
  registerResourceHandlers({ handle(channel, fn) { if (channel === 'resource:inspect') request = fn; } });
  for (const action of ['pick-directory', 'open-directory']) {
    const result = await request({}, { action, hostId:'server', path:'/data' });
    expect(result.error).toContain('仅支持 Windows 本机目录');
  }
});

it('routes a temporary terminal only to the same live PTY and tab', () => {
  const terminal = {kind:'terminal',id:'t',name:'shell',hostId:'local',sessionId:'one'};
  expect(() => resolveResourceTarget(terminal,settings,'two')).toThrow();
  const session = {tabId:'t'};
  const options = {
    topicId:'chat',resourceTarget:terminal,terminalSessionId:'one',
    hostConversationService:{ getTopic:()=>({}),resolveTerminalRuntime:()=>({assertValid:()=>{}}) },
    getSessionService:()=>({getOwnedSession:()=>session}),
  };
  const env = resolveAgentEnvironment(options);
  expect(env.context).toBe('terminal');
  session.tabId = 'another';
  expect(()=>env.assertValid()).toThrow();
  expect(()=>resolveAgentEnvironment({...options,resourceTarget:undefined})).toThrow();
});

it.each([
  ['ssh_example', './sshService.cjs', '/srv/研发 项目/a\\b'],
  ...(process.platform === 'darwin' ? [['pty_example', './ptyService.cjs', '/Users/me/项目']] : []),
])('uses the owned terminal directory for a new project (%s)', async (sessionId, service, trustedCwd) => {
  const sender = {}, tabId = 't';
  const terminal = require('./terminalSessionState.cjs');
  const lookup = vi.spyOn(require(service), 'getOwnedSession').mockReturnValue({
    sender, tabId, sessionId, commandHistory:{ trustedCwd },
  });
  let request;
  registerResourceHandlers({ handle(channel, fn) { if (channel === 'resource:inspect') request = fn; } });
  const cwd = id => request({ sender }, { action:'cwd', sessionId, tabId:id });
  terminal.reserveTab(sender, tabId, sessionId);
  try {
    expect(await cwd(tabId)).toEqual({path:trustedCwd});
    expect(lookup).toHaveBeenCalledWith(sessionId, sender);
    expect((await cwd('stale')).error).toMatch(/绑定已变化/);
  } finally {
    terminal.releaseTab(sender, tabId, sessionId);
    lookup.mockRestore();
  }
});

it('validates and previews existing directories without creating or copying projects', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(),'resource-test-'));
  try {
    writeFileSync(path.join(dir,'fixture'),'abc');
    const local = { hostId:'local',path:dir };
    expect((await inspect(local)).entries).toEqual([{name:'fixture',directory:false,size:3}]);
    const display = dir.split(path.sep).join('/');
    expect((await inspect({...local,action:'verify'})).path).toBe(display);
    require('node:fs').mkdirSync(path.join(dir,'My App'));
    expect(await inspect({...local,action:'directories'})).toEqual({
      path:display,entries:[{name:'My App',directory:true}],
    });
    await expect(inspect({...local,action:'directories',path:'~/a\x00b'})).rejects.toThrow();
    const p = {id:'p',kind:'project',...local};
    expect(resolveResourceTarget(p,{workspaceResources:{projects:[p]}}).path).toBe(dir);
    await expect(inspect({...local,path:'relative'})).rejects.toThrow();
    await expect(inspect({...local,path:path.join(dir,'fixture'),action:'verify'})).rejects.toThrow();
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

it('preserves the per-turn scope on message replay and gives only the selected route to the model', () => {
  const { buildAgentSystemPrompt } = require('./agentService.cjs');
  const { resourcePrompt } = require('./resourceTarget.cjs');
  const local = { kind:'host', id:'local', hostId:'local', name:'本机' };
  const terminal = { kind:'terminal', hostId:host.id, id:'terminal', name:'shell', host, sessionId:'ssh_one' };
  expect(snapshot({...project,once:true}).once).toBe(true);
  expect(snapshot({...project,once:'true'}).once).toBeUndefined();
  expect(snapshot(local).once).toBeUndefined();
  const prompt = (resource,context,tools) => buildAgentSystemPrompt({},context,null,tools,
    [{...host,name:'unrelated.example'}],null,[],resource) + resourcePrompt(resource, tools);
  expect(prompt(project,'host',['ssh_exec'])).toContain('/app');
  expect(prompt(project,'host',['ssh_exec'])).not.toMatch(/unrelated.example|ssh_hosts/);
  expect(prompt(local,'local',['bash'])).not.toContain('当前没有绑定主机');
  expect(prompt(terminal,'terminal',['Terminal'])).not.toMatch(/ssh_exec|旁边这个终端/);
  expect(prompt(terminal,'terminal',['Terminal'])).toContain('仅用 Terminal');
  expect(prompt(terminal,'terminal',[])).not.toContain('仅用 Terminal');
  expect(prompt(project,'host',['ssh_read'])).not.toContain('ssh_exec');
  expect(prompt(local,'local',['read'])).not.toContain('命令使用 bash');
});

it('rejects a different host before discovery or clarification on a scoped turn', async () => {
  const { executeAgentTool } = require('./agentTools.cjs');
  const discovery = vi.fn();
  for (const args of [{hostId:'another'}, {host:'another'}, {host:host.name, hostId:'another'}]) {
    const result = await executeAgentTool({ id:'test',function:{name:'ssh_exec',arguments:JSON.stringify({...args,command:'pwd'})} }, {
      resourceTarget:project, context:'host', agentConfig:{chatMode:'normal'},
      hostRuntime:{defaultHostId:host.id,searchSavedHosts:discovery,listSavedHosts:discovery},
    });
    expect(JSON.parse(result.resultText)).toMatchObject({ok:false,error:'操作主机与本轮指定对象不匹配'});
  }
  expect(discovery).not.toHaveBeenCalled();
});
