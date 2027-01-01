import { expect, it } from "vitest";
import { isLocalModelPath, modelDisplayName, toLoadableModelUrl } from "./live2dPaths";

it("loads drive-qualified models with spaces, Unicode and URL delimiters", () => {
  const file = "D:\\桌宠 #1\\Fairy.model3.json";
  expect(isLocalModelPath(file)).toBe(true);
  const url = new URL(toLoadableModelUrl(file));
  expect(url.host).toBe("local");
  expect(decodeURIComponent(url.pathname)).toBe("/D:/桌宠 #1/Fairy.model3.json");
  expect(new URL("textures/01.png", url).pathname).toMatch(/%231\/textures\/01.png$/);
  expect(modelDisplayName(file)).toBe("Fairy");
  expect(toLoadableModelUrl("/Users/me/model space/a.model3.json")).toBe("dfmodel://local/Users/me/model%20space/a.model3.json");
});
