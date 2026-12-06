import { describe, expect, it } from "vitest";
import { instanceHost, parseInstanceAddress } from "./instanceAddress";

// Same cases as `config.rs` in the native core.
describe("parseInstanceAddress", () => {
  it.each([
    ["https://kit.example.org/", "https://kit.example.org"],
    ["http://127.0.0.1:8000", "http://127.0.0.1:8000"],
    ["http://localhost:8000/", "http://localhost:8000"],
    ["demo.uniaikit.de", "https://demo.uniaikit.de"],
    ["  demo.uniaikit.de/  ", "https://demo.uniaikit.de"],
    ["https://uni.example.org/kit/?x=1#y", "https://uni.example.org/kit"],
  ])("accepts %s", (raw, url) => {
    expect(parseInstanceAddress(raw)).toEqual({ ok: true, url });
  });

  it("refuses plain http to remote hosts", () => {
    expect(parseInstanceAddress("http://kit.example.org")).toEqual({
      ok: false,
      code: "instance_insecure_url",
    });
  });

  it.each([
    "",
    "   ",
    "not a url",
    "ftp://kit.example.org",
    "https://",
    "https://user:pw@kit.example.org",
  ])("refuses %j", (raw) => {
    expect(parseInstanceAddress(raw)).toEqual({ ok: false, code: "instance_invalid_url" });
  });
});

describe("instanceHost", () => {
  it("shows host and path without the scheme", () => {
    expect(instanceHost("https://demo.uniaikit.de")).toBe("demo.uniaikit.de");
    expect(instanceHost("https://uni.example.org/kit")).toBe("uni.example.org/kit");
  });
});
