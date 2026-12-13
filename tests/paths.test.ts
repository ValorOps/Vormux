import { test } from "node:test";
import assert from "node:assert/strict";
import { folderName, parseOsc7, tildify, workspaceName } from "../src/paths.ts";

test("OSC 7 from zsh and bash", () => {
  assert.equal(parseOsc7("file://mac.local/Users/dana/src/vormux"), "/Users/dana/src/vormux");
  assert.equal(parseOsc7("file://web-01/home/dana/My%20Files"), "/home/dana/My Files");
  assert.equal(parseOsc7("not a url"), "");
});

test("OSC 7 from PowerShell and cmd on Windows", () => {
  assert.equal(parseOsc7("file://DESKTOP-1/C:/Users/dana/Projects"), "C:\\Users\\dana\\Projects");
  assert.equal(parseOsc7("file://DESKTOP-1/C:/"), "C:\\");
  assert.equal(parseOsc7("file://localhost/C:\\Users\\dana"), "C:\\Users\\dana");
  assert.equal(parseOsc7("file://localhost/D:"), "D:\\");
  assert.equal(parseOsc7("file://DESKTOP-1/C:/50%25%20off"), "C:\\50% off");
});

test("home folders shown as ~", () => {
  assert.equal(tildify("/Users/dana/src"), "~/src");
  assert.equal(tildify("/home/dana"), "~");
  assert.equal(tildify("C:\\Users\\dana\\Projects"), "~\\Projects");
  assert.equal(tildify("c:\\users\\dana"), "~");
  assert.equal(tildify("D:\\Users\\dana"), "~");
  assert.equal(tildify("C:\\Windows"), "C:\\Windows");
});

test("folder names", () => {
  assert.equal(folderName("/Users/dana/src/vormux"), "vormux");
  assert.equal(folderName("/"), "/");
  assert.equal(folderName("C:\\Users\\dana\\Projects"), "Projects");
  assert.equal(folderName("C:\\"), "C:\\");
});

test("workspaces in the home folder are called Home", () => {
  assert.equal(workspaceName("/Users/dana"), "Home");
  assert.equal(workspaceName("/home/dana"), "Home");
  assert.equal(workspaceName("C:\\Users\\dana"), "Home");
  assert.equal(workspaceName("/Users/dana/src/vormux"), "vormux");
  assert.equal(workspaceName("/Users"), "Users");
  assert.equal(workspaceName("/"), "/");
});
