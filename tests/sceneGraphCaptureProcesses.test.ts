import assert from "node:assert/strict";
import test from "node:test";

import {
  windowsWorkspaceCaptureCleanupScript,
  windowsWorkspaceCaptureProcessIdsScript,
} from "../scripts/sceneGraphCaptureProcesses.ts";

test("Windows Graph capture cleanup is workspace-scoped and preserves baseline processes", () => {
  const root = "D:\\work's\\NanoMusic";
  const list = windowsWorkspaceCaptureProcessIdsScript(root);
  const cleanup = windowsWorkspaceCaptureCleanupScript(root, [12, 34]);

  for (const script of [list, cleanup]) {
    assert.match(script, /D:\\work''s\\NanoMusic/);
    assert.match(script, /src-tauri\\target/);
    assert.match(script, /nanomusic\.exe/);
    assert.match(script, /tauri\.js/);
    assert.match(script, /vite\.js/);
  }
  assert.match(cleanup, /\$keep=@\(12,34\)/);
  assert.match(cleanup, /Stop-Process/);
});
