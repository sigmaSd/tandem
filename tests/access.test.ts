// A phone without "All files access": Android hides the files of other apps with no error, so they look deleted.
// Played here by moving the phone's files away while its shell says the access is missing.

import { put, scratch, tree } from "./_env.ts";
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { afterEach, expect, test } from "vite-plus/test";
import { Core } from "../src/core.ts";
import { copies, pair, reach, running, stopAll, syncNow, tandem } from "./_tandem.ts";

afterEach(stopAll);

/** A phone's folder and its "All files access": `hide` takes the access away, `show` gives it back. */
function phoneAccess() {
  let sees = true;
  return {
    shell: { seesAllFiles: () => Promise.resolve(sees) },
    hide(folder: string) {
      sees = false;
      rmSync(`${folder}-hidden`, { recursive: true, force: true });
      renameSync(folder, `${folder}-hidden`);
      mkdirSync(folder);
    },
    show(folder: string) {
      sees = true;
      rmSync(folder, { recursive: true, force: true });
      renameSync(`${folder}-hidden`, folder);
    },
  };
}

async function refused(core: Core, copyId: string) {
  core.compare(copyId);
  return (await reach(core, "error", "review", "done")) as { phase: string; message?: string };
}

test("access: never given, nothing is compared from either side, and all is well once it is", async () => {
  const access = phoneAccess();
  const phone = await tandem("access-phone", { "a.txt": "1", "b.txt": "2" }, { shell: access.shell });
  const pc = await tandem("access-pc");
  const { onA, onB } = await pair(phone.core, pc.core);
  access.hide(phone.folder);

  expect(await refused(phone.core, onA)).toMatchObject({
    phase: "error",
    message: expect.stringContaining("All files access") as string,
  });
  expect(await refused(pc.core, onB)).toMatchObject({
    phase: "error",
    message: expect.stringContaining("access-phone") as string,
  });
  expect(phone.core.state().access).toBe(false);
  await pc.core.refreshStatus();
  expect(pc.core.state().folders[0].copies[0].status).toMatchObject({
    there: { known: false, why: "access" },
  });
  await phone.core.refreshStatus();
  const mine = phone.core.state().folders[0].copies[0].status!;
  expect(mine.here).toEqual({ known: false, why: "access" });
  expect(mine.both).toBeUndefined();

  access.show(phone.folder);
  await phone.core.checkAccess(); // the window came back to the front
  expect(phone.core.state().access).toBe(true);
  expect(await syncNow(phone.core, onA)).toMatchObject({ sent: 2, inSync: true });
  expect(tree(pc.folder)).toEqual({ "a.txt": "1", "b.txt": "2" });
});

test("access: withdrawn after a sync, the files it hides are not deleted on the computer", async () => {
  const access = phoneAccess();
  const files = { "a.txt": "1", "b.txt": "2", "sub/c.txt": "3" };
  const phone = await tandem("withdrawn-phone", files, { shell: access.shell });
  const pc = await tandem("withdrawn-pc");
  const { onA, onB } = await pair(phone.core, pc.core);
  await syncNow(phone.core, onA);

  // Android stops the app as it takes the access away: Tandem starts again without it. A file the app wrote
  // itself is still shown, so the folder doesn't look empty
  await phone.core.stop();
  access.hide(phone.folder);
  put(phone.folder, { "a.txt": "1" });
  const again = new Core(phone.core.stateDir, { discovery: false, bind: "127.0.0.1", port: 0 });
  again.shell = { ...again.shell, ...access.shell };
  await again.init();
  running.push(again);
  pc.core.config.devices[0].address = `127.0.0.1:${again.port}`;
  again.config.devices[0].address = `127.0.0.1:${pc.core.port}`;

  expect((await refused(again, copies(again)[0].id)).phase).toBe("error");
  expect((await refused(pc.core, onB)).phase).toBe("error");
  expect(tree(pc.folder)).toEqual(files);

  access.show(phone.folder);
  expect(await syncNow(again, copies(again)[0].id)).toMatchObject({ removed: 0, inSync: true });
  expect(tree(pc.folder)).toEqual(files);
  expect(tree(phone.folder)).toEqual(files);
});

test("access: a shell that doesn't answer counts as no access", async () => {
  const { core } = await tandem(
    "access-mute",
    { "a.txt": "1" },
    {
      shell: { seesAllFiles: () => Promise.reject(new Error("unknown call")) },
    },
  );
  expect(core.state().access).toBe(false);
});

test("access: asked for from the window, the folders are read once it is given", async () => {
  let sees = false;
  const { core } = await tandem(
    "access-ask",
    { "a.txt": "1" },
    {
      shell: { seesAllFiles: () => Promise.resolve(sees), askAllFiles: () => Promise.resolve((sees = true)) },
    },
  );
  expect(core.state().folders[0].why).toBe("access");
  await core.askAccess();
  await core.settled();
  expect(core.state()).toMatchObject({ access: true, folders: [{ live: true }] });
});

test("core: files left out are told with the result, from both sides", async () => {
  const a = await tandem("left-out-a", { "a.txt": "1", "server.log": "x" });
  const b = await tandem("left-out-b", { "a.txt": "1", "b.tmp": "x", ".git/config": "x" });
  const { onA } = await pair(a.core, b.core);
  const s = await syncNow(a.core, onA);
  expect(s.inSync).toBe(true);
  expect(s.left).toEqual({ n: 3, names: [".git/", "b.tmp", "server.log"] });
});

// (not on Windows, which can't hold the name either: the file could not be made)
test.skipIf(process.platform === "win32")(
  "core: a name the phone can't hold is left alone and said so, whichever side syncs",
  async () => {
    const phone = await tandem("names-phone", {}, { names: "android" });
    const pc = await tandem("names-pc", { "ok.txt": "1", "what?.txt": "2" }, { names: null });
    const { onA, onB } = await pair(phone.core, pc.core);
    for (const [core, id] of [
      [phone.core, onA],
      [pc.core, onB],
    ] as const) {
      const s = await syncNow(core, id);
      expect(s.problems).toEqual([{ path: "what?.txt", result: "name" }]);
      expect(s.inSync).toBe(false);
    }
    expect(tree(phone.folder)).toEqual({ "ok.txt": "1" });
    await phone.core.refreshStatus();
    expect(phone.core.state().folders[0].copies[0].status!.both).toMatchObject({ receive: 0, other: 1 });
    await pc.core.refreshStatus();
    expect(pc.core.state().folders[0].copies[0].status!.both).toMatchObject({ send: 0, other: 1 });
  },
);

test("access: missing is said from the start, before any folder is chosen", async () => {
  const core = new Core(scratch("access-first"), { discovery: false, bind: "127.0.0.1", port: 0 });
  core.shell = { ...core.shell, seesAllFiles: () => Promise.resolve(false) };
  await core.init();
  running.push(core);
  expect(core.state()).toMatchObject({ access: false, folders: [] });
});
