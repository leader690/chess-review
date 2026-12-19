# Chess Review

A responsive, installable chess game analysis application built with React, TypeScript, Vite, chess.js and Stockfish.

## Goals
- Import public Chess.com games by username and browse every available monthly archive.
- Import PGN by paste or upload.
- Analyze positions with a real Stockfish WebAssembly engine running in a Web Worker.
- Review move evaluations, best moves, principal variations and evaluation swings.
- Persist the game library and completed analysis locally.
- No artificial application-level game or review quotas. Actual engine speed depends on device resources.

## Development
```bash
npm install
npm run dev
npm run typecheck
npm test
npm run build
```

## Deployment
Designed for Vercel. The production build is static and does not require a server-side Chess.com credential. Chess.com public API availability and browser CORS behavior are checked at runtime; PGN import remains available as a fallback.

## Accuracy
Accuracy and move labels are estimates derived from engine evaluation loss. They are not Chess.com's proprietary scores. Brilliant-move labels are intentionally conservative and are not inferred solely from matching the engine's top move.
