import assert from "node:assert/strict";
import test from "node:test";
import { translate } from "../src/i18n/index.ts";

test("the updater shows real timestamps and versions in both locales", () => {
  for (const lang of ["zh-CN", "en"]) {
    assert.ok(translate(lang, "updates.lastChecked", { time: "01/01 12:34" }).includes("01/01 12:34"));
    for (const key of ["updates.newVersionBadge", "updates.availableDesc"] as const) {
      const message = translate(lang, key, { version: "v0.3.1" });
      assert.ok(message.includes("v0.3.1"));
      assert.doesNotMatch(message, /[{}]/);
    }
  }
});
