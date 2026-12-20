import { describe, expect, it } from "vitest";
import { fetchChessComGames, fetchJsonWithRetry } from "./chessCom";

const fakeResponse = (status:number, body:unknown):Response => ({
  ok:status>=200&&status<300,
  status,
  headers:{get:()=>null},
  json:async()=>body
} as unknown as Response);

describe("Chess.com archive importer", () => {
  it("retries temporary server failures", async () => {
    let calls = 0;
    const fetcher = async () => {
      calls++;
      if (calls === 1) return fakeResponse(503, { error: "temporary failure" });
      return fakeResponse(200, { ok: true });
    };
    await expect(fetchJsonWithRetry("https://example.test/archive", fetcher, 2)).resolves.toEqual({ ok: true });
    expect(calls).toBe(2);
  });

  it("reports failed monthly archives instead of silently claiming a complete import", async () => {
    const fetcher = async (url:string) => {
      if (url.endsWith("/games/archives")) {
        return fakeResponse(200, { archives: ["https://example.test/good", "https://example.test/missing"] });
      }
      if (url.endsWith("/good")) {
        return fakeResponse(200, { games: [{ uuid: "game-1", pgn: "1. e4 *", end_time: 10 }] });
      }
      return fakeResponse(404, { error: "not found" });
    };
    const result = await fetchChessComGames("sample-user", fetcher);
    expect(result.games).toHaveLength(1);
    expect(result.failedArchives).toEqual(["https://example.test/missing"]);
    expect(result.archives).toBe(2);
  });
});
