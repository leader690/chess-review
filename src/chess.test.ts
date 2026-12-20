import { describe, expect, it } from "vitest";
import { Chess } from "chess.js";

describe("chess rules and PGN", () => {
  it("starts with 20 legal moves", () => {
    const game = new Chess();
    expect(game.moves()).toHaveLength(20);
  });
  it("replays a legal opening and produces the expected position", () => {
    const game = new Chess();
    for (const move of ["e4", "e5", "Nf3", "Nc6", "Bb5"]) game.move(move);
    expect(game.history()).toEqual(["e4", "e5", "Nf3", "Nc6", "Bb5"]);
    expect(game.isCheck()).toBe(false);
  });
  it("parses a PGN and preserves its result header", () => {
    const game = new Chess();
    game.loadPgn('[Event "Test"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 1-0');
    expect(game.getHeaders().Result).toBe("1-0");
    expect(game.history()).toHaveLength(4);
  });
  it("recognizes the final Qd3# position as checkmate", () => {
    const game = new Chess("1Q6/8/8/8/4k3/3Q4/3K4/8 b - - 0 59");
    expect(game.isCheckmate()).toBe(true);
    expect(game.isGameOver()).toBe(true);
  });
  it("rejects an illegal move sequence", () => {
    const game = new Chess();
    expect(() => game.move("e5")).toThrow();
  });
});
