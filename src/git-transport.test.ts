import { describe, expect, test, vi } from "vitest";
import {
  bothTransportsNote,
  GitTransport,
  sourceToRemoteUrls,
} from "./git-transport";
import { BothTransportsError } from "./installer-core";

const URLS = {
  https: "https://github.com/acme/priv.git",
  ssh: "git@github.com:acme/priv.git",
};
const authError = () =>
  Object.assign(new Error("git failed"), {
    stderr:
      "fatal: could not read Username for 'https://github.com': terminal prompts disabled\n",
  });

/** A git stand-in for a private repo: HTTPS fails on auth, SSH works. */
const privateRepo = () =>
  vi.fn(async (url: string) => {
    if (url.startsWith("https:")) throw authError();
    return url;
  });

describe("sourceToRemoteUrls", () => {
  test("builds both URLs and drops a #ref:path fragment", () => {
    expect(sourceToRemoteUrls("github:acme/priv")).toEqual(URLS);
    expect(sourceToRemoteUrls("github:acme/priv#v2:skills/x")).toEqual(URLS);
  });

  test("keeps a file:// source, which has no SSH form", () => {
    expect(sourceToRemoteUrls("file:///tmp/r.git")).toEqual({
      https: "file:///tmp/r.git",
      ssh: null,
    });
  });

  test.each([
    "github:-oProxyCommand=x/y",
    "github:a/b;c",
    "github:a/b@evil.com",
    "github:a@evil.com/b",
    "github:../x",
    "github:a/b\nc",
    "github:a/b\n",
    "github:a/b/c",
    "github:a",
    "github:",
    "--upload-pack=touch x",
    "local:/tmp/x",
    "https://evil.com/a/b",
  ])("refuses %j", (source) => {
    expect(sourceToRemoteUrls(source)).toBeNull();
  });
});

describe("GitTransport", () => {
  test.each([
    ["https", URLS.https],
    ["ssh", URLS.ssh],
  ] as const)(
    "%s uses that URL only, even when it fails",
    async (mode, url) => {
      const fn = vi.fn(async (_url: string) => {
        throw authError();
      });
      await expect(new GitTransport(mode).run(URLS, fn)).rejects.toThrow(
        "git failed",
      );
      expect(fn.mock.calls).toEqual([[url]]);
    },
  );

  test("auto makes one call when HTTPS succeeds", async () => {
    const fn = vi.fn(async (url: string) => url);
    const transport = new GitTransport();
    expect(await transport.run(URLS, fn)).toBe(URLS.https);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(transport.urlFor(URLS)).toBe(URLS.https);
  });

  test("auto does not try SSH when HTTPS fails for another reason", async () => {
    const fn = vi.fn(async (_url: string) => {
      throw new Error("Could not resolve host: github.com");
    });
    await expect(new GitTransport().run(URLS, fn)).rejects.toThrow("resolve");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  test("auto does not take a timed-out HTTPS attempt for an auth failure", async () => {
    const fn = vi.fn(async (_url: string) => {
      throw Object.assign(authError(), { killed: true });
    });
    await expect(new GitTransport().run(URLS, fn)).rejects.toThrow();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  test("after an auth failure, later steps go straight to SSH", async () => {
    const fn = privateRepo();
    const transport = new GitTransport();
    expect(await transport.run(URLS, fn)).toBe(URLS.ssh);
    expect(await transport.run(URLS, fn)).toBe(URLS.ssh);
    expect(fn.mock.calls.flat()).toEqual([URLS.https, URLS.ssh, URLS.ssh]);
    expect(transport.urlFor(URLS)).toBe(URLS.ssh);
  });

  test("concurrent steps share one HTTPS attempt, whatever the case", async () => {
    const fn = privateRepo();
    const transport = new GitTransport();
    const upper = {
      https: "https://github.com/Acme/Priv.git",
      ssh: "git@github.com:Acme/Priv.git",
    };
    await Promise.all(
      [URLS, URLS, upper, URLS].map((urls) => transport.run(urls, fn)),
    );
    const https = fn.mock.calls.flat().filter((u) => u.startsWith("https:"));
    expect(https).toEqual([URLS.https]);
    expect(fn).toHaveBeenCalledTimes(5);
  });

  test("another repository is still tried over HTTPS", async () => {
    const transport = new GitTransport();
    await transport.run(URLS, privateRepo());
    const other = {
      https: "https://github.com/acme/pub.git",
      ssh: "git@github.com:acme/pub.git",
    };
    expect(await transport.run(other, async (url) => url)).toBe(other.https);
  });

  test("a waiting step runs when the first attempt fails without auth", async () => {
    let calls = 0;
    const fn = async (url: string) => {
      if (calls++ === 0) throw new Error("Could not resolve host");
      return url;
    };
    const transport = new GitTransport();
    const [first, second] = await Promise.allSettled([
      transport.run(URLS, fn),
      transport.run(URLS, fn),
    ]);
    expect(first.status).toBe("rejected");
    expect(second).toEqual({ status: "fulfilled", value: URLS.https });
  });

  test("file:// ignores the transport", async () => {
    const file = { https: "file:///tmp/r.git", ssh: null };
    for (const mode of ["https", "ssh", "auto"] as const) {
      const transport = new GitTransport(mode);
      expect(await transport.run(file, async (url) => url)).toBe(file.https);
      expect(transport.urlFor(file)).toBe(file.https);
    }
  });

  test("when both fail, both reasons are kept, on the memoized path too", async () => {
    const transport = new GitTransport();
    const fn = async (url: string) => {
      throw url.startsWith("https:")
        ? authError()
        : Object.assign(new Error("x"), {
            stderr:
              "git@github.com: Permission denied (publickey).\nfatal: y\n",
          });
    };
    for (let i = 0; i < 2; i++) {
      const err = await transport.run(URLS, fn).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BothTransportsError);
      expect(bothTransportsNote(err)).toBe(
        " (HTTPS: fatal: could not read Username for 'https://github.com': terminal prompts disabled; SSH: git@github.com: Permission denied (publickey).)",
      );
    }
    expect(bothTransportsNote(authError())).toBe("");
  });
});
