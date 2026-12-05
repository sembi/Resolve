import { describe, expect, it } from "vitest";
import { checkPassword, hashPassword } from "../lib/judges";

describe("judge passwords", () => {
  it("hash with a per-user salt and verify", async () => {
    const a = await hashPassword("correct horse 1");
    const b = await hashPassword("correct horse 1");
    expect(a).not.toBe(b);
    expect(a).not.toContain("correct horse");
    expect(await checkPassword("correct horse 1", a)).toBe(true);
    expect(await checkPassword("correct horse 2", a)).toBe(false);
  });
});
