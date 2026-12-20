import { describe, expect, it } from "vitest";
import { Chess } from "chess.js";
import { chessComResult, classifyMoves, describeMoveImpact, explainReview, isBrilliantMove, isNetSacrifice, legalAttackers, positions, threatsAfterMove } from "./App";

describe("Chess.com result mapping", () => {
  it("preserves wins and draws instead of marking draws as unfinished", () => {
    expect(chessComResult("win", "checkmated")).toBe("1-0");
    expect(chessComResult("resigned", "win")).toBe("0-1");
    expect(chessComResult("agreed", "agreed")).toBe("1/2-1/2");
    expect(chessComResult("stalemate", "stalemate")).toBe("1/2-1/2");
    expect(chessComResult("abandoned", "abandoned")).toBe("*");
  });
});

describe("chess rules and PGN", () => {
  it("starts with 20 legal moves", () => {
    const game = new Chess();
    expect(game.moves()).toHaveLength(20);
  });
  it("replays a PGN from its custom FEN starting position", () => {
    const pgn = '[Event "Custom start"]\n[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"]\n[Result "*"]\n\n1. e4 *';
    const result = positions(pgn);
    expect(result.fens[0]).toContain("4P3");
    expect(new Chess(result.fens[1]).get("e4")).toMatchObject({type:"p",color:"w"});
    expect(new Chess(result.fens[1]).get("e2")).toBeUndefined();
    expect(result.moves).toEqual(["e4"]);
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

describe("tactical threat detection", () => {
  it("does not count a pinned rook as a legal attacker", () => {
    const fen = "4k3/3Qr3/8/8/8/8/8/4R1K1 b - - 0 1";
    expect(legalAttackers(fen, "d7", "b")).not.toContain("e7");
  });

  it("finds a legal attack on an undefended queen", () => {
    const fen = "4k3/8/8/3q4/8/8/8/3RK2R w - - 0 1";
    expect(legalAttackers(fen, "d5", "w")).toContain("d1");
  });

  it("returns no tactical arrows for a quiet starting position", () => {
    const game = new Chess();
    expect(threatsAfterMove(game.fen())).toEqual([]);
  });
});

describe("move coaching explanations", () => {
  it("names the actual material won by a legal move", () => {
    const fen = "4k3/8/8/3q4/8/8/8/3RK2R w - - 0 1";
    expect(describeMoveImpact(fen, "d1d5", "you")).toContain("captures the opponent's queen on d5");
  });

  it("does not invent an engine explanation before analysis is available", () => {
    const fen = new Chess().fen();
    expect(explainReview(fen, "e2e4", undefined, "Unrated")).toContain("best-move comparison");
  });

  it("explains the engine's alternative and the evaluation cost", () => {
    const fen = new Chess().fen();
    const review = {
      loss: 180, winLoss: 8.5, bestMove: "d2d4", bestPv: ["d2d4", "d7d5"],
      playedPv: ["e2e4", "d7d5"], alternatives: [],
      best: {cp: 20, mate: null, best: "d2d4", pv: ["d2d4", "d7d5"], depth: 16},
      played: {cp: -160, mate: null, best: "e2e4", pv: ["e2e4", "d7d5"], depth: 16}
    };
    const explanation = explainReview(fen, "e2e4", review, "Mistake");
    expect(explanation).toContain("Stockfish's top choice was");
    expect(explanation).toContain("Engine cost");
    expect(explanation.length).toBeLessThan(600);
  });
});

describe("brilliant move classification", () => {
  const sacrificeFen = "k2r4/8/8/3p4/8/8/8/3R3K w - - 0 1";

  it("does not call a sacrifice brilliant when the resulting evaluation is still losing", () => {
    const review = {
      loss: 0, winLoss: 0.1, bestMove: "d1d5", bestPv: ["d1d5"],
      playedPv: ["d1d5"], alternatives: [],
      best: {cp: -70, mate: null, best: "d1d5", pv: ["d1d5"], depth: 16},
      played: {cp: -80, mate: null, best: "d1d5", pv: ["d1d5"], depth: 16}
    };
    expect(isBrilliantMove(sacrificeFen, "d1d5", review)).toBe(false);
  });

  it("allows a sound sacrifice to be brilliant when it leaves a clear advantage", () => {
    const review = {
      loss: 0, winLoss: 0.1, bestMove: "d1d5", bestPv: ["d1d5"],
      playedPv: ["d1d5", "d8d5"], alternatives: [],
      best: {cp: 160, mate: null, best: "d1d5", pv: ["d1d5", "d8d5"], depth: 16},
      played: {cp: 150, mate: null, best: "d1d5", pv: ["d1d5", "d8d5"], depth: 16}
    };
    expect(isBrilliantMove(sacrificeFen, "d1d5", review)).toBe(true);
  });

  it("does not treat an equal-value exchange as a sacrifice", () => {
    const equalTradeFen = "k2r4/4q3/8/8/8/8/8/3R3K w - - 0 1";
    expect(isNetSacrifice(equalTradeFen, "d1d8", ["d1d8", "e7d8"])).toBe(false);
  });

  it("keeps a genuinely costly sacrifice classified as a mistake", () => {
    const review = {
      loss: 850, winLoss: 8.5, bestMove: "h1g1", bestPv: ["h1g1"],
      playedPv: ["d1d5"], alternatives: [],
      best: {cp: 20, mate: null, best: "h1g1", pv: ["h1g1"], depth: 16},
      played: {cp: -80, mate: null, best: "d1d5", pv: ["d1d5"], depth: 16}
    };
    expect(classifyMoves(["Rxd5"], [false], [review], [sacrificeFen])).toEqual(["Mistake"]);
  });
});
