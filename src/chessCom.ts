export type ChessComGame = {
  uuid?:string;
  url?:string;
  pgn?:string;
  end_time?:number;
  time_class?:string;
  white?:{username?:string;result?:string};
  black?:{username?:string;result?:string};
};
type JsonFetcher = (url:string)=>Promise<Response>;

const wait = (ms:number) => new Promise(resolve => setTimeout(resolve, ms));

export async function fetchJsonWithRetry<T = any>(
  url:string,
  fetcher:JsonFetcher = fetch,
  attempts = 3
):Promise<T> {
  let lastError:unknown;
  for (let attempt=0; attempt<attempts; attempt++) {
    try {
      const response = await fetcher(url);
      if (response.ok) return await response.json() as T;
      const retryable = response.status === 429 || response.status >= 500;
      const error = new Error("Chess.com returned HTTP " + response.status + " for " + url);
      if (!retryable || attempt === attempts - 1) throw error;
      lastError = error;
      const retryAfter = Number(response.headers.get("Retry-After"));
      await wait(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 10000) : 500 * (attempt + 1));
    } catch (error) {
      lastError = error;
      if (attempt === attempts - 1) break;
      // HTTP 4xx errors are not retried; network errors and server errors are.
      if (error instanceof Error && /HTTP 4\d\d/.test(error.message) && !/HTTP 429/.test(error.message)) throw error;
      await wait(500 * (attempt + 1));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Chess.com request failed after retries.");
}

export async function fetchChessComGames(username:string, fetcher:JsonFetcher = fetch) {
  const clean = username.trim();
  if (!clean) throw new Error("Enter a Chess.com username first.");
  const base = "https://api.chess.com/pub/player/" + encodeURIComponent(clean);
  const archiveData = await fetchJsonWithRetry<{archives?:string[]}>(base + "/games/archives", fetcher);
  const archives = archiveData.archives || [];
  const games:ChessComGame[] = [];
  const failedArchives:string[] = [];
  for (let i=0; i<archives.length; i++) {
    try {
      const data = await fetchJsonWithRetry<{games?:ChessComGame[]}>(archives[i], fetcher);
      games.push(...(data.games || []).filter(game => !!game.pgn));
    } catch {
      failedArchives.push(archives[i]);
    }
  }
  games.sort((a,b) => (b.end_time || 0) - (a.end_time || 0));
  return { archives:archives.length, games, failedArchives };
}
