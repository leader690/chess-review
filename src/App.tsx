import { useEffect, useMemo, useRef, useState } from "react";
import { Chess } from "chess.js";

type Game = { id:string; pgn:string; white:string; black:string; date:string; result:string; speed:string };
type Score = { cp:number; best:string; pv:string[]; depth:number };
const STORE="chess-review-games-v1";
const pieces:Record<string,string>={wk:"♔",wq:"♕",wr:"♖",wb:"♗",wn:"♘",wp:"♙",bk:"♚",bq:"♛",br:"♜",bb:"♝",bn:"♞",bp:"♟"};
function fromPgn(pgn:string):Game {
 const c=new Chess(); c.loadPgn(pgn); const h=c.getHeaders();
 return {id:crypto.randomUUID(),pgn,white:h.White||"White",black:h.Black||"Black",date:h.Date||"",result:h.Result||"*",speed:h.TimeControl||"Unknown"};
}
function positions(pgn:string) {
 const c=new Chess(); c.loadPgn(pgn); const sans=c.history(); const r=new Chess(); const fens=[r.fen()];
 for(const san of sans){r.move(san);fens.push(r.fen());}
 return {fens,moves:sans};
}
function classifyMoves(pgn:string, sans:string[], scores:Score[]) {
 const replay=new Chess();
 return sans.map((san,i)=>{
  const before=scores[i]?.cp??0;
  const after=scores[i+1]?.cp??0;
  const loss=Math.max(0,i%2===0?before-after:after-before);
  const move=replay.move(san);
  const opponent=move.color==="w"?"b":"w";
  const uci=move.from+move.to+(move.promotion||"");
  // Conservative "brilliant" heuristic: Stockfish's top move, negligible
  // evaluation loss, and a non-pawn piece deliberately entering a square
  // where enemy attackers outnumber friendly defenders.
  const isSacrificial=move.piece!=="p"&&move.piece!=="k"&&
   replay.isAttacked(move.to,opponent)&&
   replay.attackers(move.to,opponent).length>replay.attackers(move.to,move.color).length;
  if(isSacrificial&&scores[i]?.best===uci&&loss<=25)return "Brilliant";
  if(loss<20)return "Best";
  if(loss<50)return "Excellent";
  if(loss<100)return "Good";
  if(loss<180)return "Inaccuracy";
  if(loss<300)return "Mistake";
  return "Blunder";
 });
}
function moveIcon(label:string) {
 return ({Brilliant:"✦",Blunder:"‼",Mistake:"!",Inaccuracy:"?!"} as Record<string,string>)[label]||"";
}
function App(){
 const [username,setUsername]=useState(""); const [games,setGames]=useState<Game[]>([]);
 const [selected,setSelected]=useState<Game|null>(null); const [pgn,setPgn]=useState("");
 const [status,setStatus]=useState("Ready"); const [error,setError]=useState("");
 const [busy,setBusy]=useState(false); const [progress,setProgress]=useState(0);
 const [depth,setDepth]=useState(14); const [scores,setScores]=useState<Score[]>([]);
 const [labels,setLabels]=useState<string[]>([]); const [ply,setPly]=useState(0);
 const [filter,setFilter]=useState(""); const [theme,setTheme]=useState("dark");
 const [archives,setArchives]=useState(0); const worker=useRef<Worker|null>(null);
 const cancel=useRef(false); const pending=useRef<((s:Score)=>void)|null>(null);
 const latest=useRef<Score>({cp:0,best:"",pv:[],depth:0});
 useEffect(()=>{try{const d=JSON.parse(localStorage.getItem(STORE)||"[]");setGames(d);}catch{}},[]);
 useEffect(()=>{localStorage.setItem(STORE,JSON.stringify(games));},[games]);
 useEffect(()=>()=>worker.current?.terminate(),[]);
 const gamePositions=useMemo(()=>selected?positions(selected.pgn):null,[selected]);
 const board=useMemo(()=>gamePositions?new Chess(gamePositions.fens[Math.min(ply,gamePositions.fens.length-1)]).board():null,[gamePositions,ply]);
 const ensureEngine=()=>new Promise<void>((resolve,reject)=>{
  if(worker.current){resolve();return;}
  setStatus("Loading Stockfish 19 WASM…");
  const w=new Worker("/engine/stockfish-19-lite-single.js"); worker.current=w;
  const timeout=window.setTimeout(()=>reject(new Error("Stockfish initialization timed out.")),30000);
  w.onerror=()=>{clearTimeout(timeout);reject(new Error("Stockfish worker failed to load."));};
  w.onmessage=(e:MessageEvent<string>)=>{
   const line=String(e.data);
   if(line==="uciok")w.postMessage("isready");
   if(line==="readyok"){clearTimeout(timeout);setStatus("Stockfish 19 ready");resolve();}
   if(line.startsWith("info ")){
    const cp=Number(line.match(/score cp (-?\d+)/)?.[1]||0);
    const mate=line.match(/score mate (-?\d+)/);
    const pv=line.match(/pv (.+)$/)?.[1]?.trim().split(/\s+/)||[];
    latest.current={cp:mate?Math.sign(Number(mate[1]))*10000:cp,best:pv[0]||"",pv,depth:Number(line.match(/depth (\d+)/)?.[1]||0)};
   }
   if(line.startsWith("bestmove ")){pending.current?.({...latest.current,best:line.split(/\s+/)[1]||""});pending.current=null;}
  };
  w.postMessage("uci");
 });
 const search=(fen:string)=>new Promise<Score>(resolve=>{
  if(!worker.current)throw new Error("Engine is not ready");
  latest.current={cp:0,best:"",pv:[],depth:0};pending.current=resolve;
  worker.current.postMessage("position fen "+fen);worker.current.postMessage("go depth "+depth);
 });
 const fetchGames=async()=>{
  if(!username.trim())return;setBusy(true);setError("");setStatus("Fetching Chess.com archives…");
  try{
   const res=await fetch("https://api.chess.com/pub/player/"+encodeURIComponent(username.trim())+"/games/archives");
   if(!res.ok)throw new Error(res.status===404?"Username not found.":"Chess.com API returned HTTP "+res.status);
   const urls:string[]=(await res.json()).archives||[];setArchives(urls.length);
   const found:Game[]=[];
   for(let i=0;i<urls.length;i++){
    setStatus("Fetching archive "+(i+1)+" of "+urls.length);
    const response=await fetch(urls[i]);if(!response.ok)continue;
    const data=await response.json();
    for(const g of data.games||[])if(g.pgn)found.push({id:g.uuid||g.url||crypto.randomUUID(),pgn:g.pgn,white:g.white?.username||"White",black:g.black?.username||"Black",date:g.end_time?new Date(g.end_time*1000).toISOString().slice(0,10):"",result:g.white?.result==="win"?"1-0":g.black?.result==="win"?"0-1":"*",speed:g.time_class||"Unknown"});
   }
   found.sort((a,b)=>b.date.localeCompare(a.date));setGames(found);setStatus("Loaded "+found.length+" games from "+urls.length+" archives.");
  }catch(e){setError(e instanceof Error?e.message:"Game import failed. PGN import is still available.");setStatus("Import failed");}
  finally{setBusy(false);}
 };
 const load=(text:string)=>{
  try{const g=fromPgn(text);setSelected(g);setPgn(text);setScores([]);setLabels([]);setPly(0);setGames(old=>[g,...old.filter(x=>x.pgn!==text)]);setError("");setStatus("Game loaded.");}
  catch(e){setError(e instanceof Error?e.message:"Invalid PGN");}
 };
 const analyze=async()=>{
  if(!gamePositions)return;cancel.current=false;setBusy(true);setError("");setScores([]);setLabels([]);setProgress(0);
  try{
   await ensureEngine();const all:Score[]=[];
   for(let i=0;i<gamePositions.fens.length;i++){
    if(cancel.current)break;
    const raw=await search(gamePositions.fens[i]);const turn=gamePositions.fens[i].split(" ")[1];
    all.push({...raw,cp:turn==="w"?raw.cp:-raw.cp});setScores([...all]);setProgress(Math.round((i+1)/gamePositions.fens.length*100));
   }
   if(!cancel.current&&all.length===gamePositions.fens.length){
    setLabels(classifyMoves(selected!.pgn,gamePositions.moves,all));
    setStatus("Review complete — "+all.length+" positions analyzed.");
   }else setStatus("Analysis stopped. Start again to rerun.");
  }catch(e){setError(e instanceof Error?e.message:"Stockfish failed.");setStatus("Analysis failed");}
  finally{setBusy(false);}
 };
 const filtered=games.filter(g=>(g.white+" "+g.black+" "+g.date).toLowerCase().includes(filter.toLowerCase()));
 const moveNames=gamePositions?.moves||[];
 const current=ply?moveNames[ply-1]:null;
 const evalNow=scores[ply];
 return <div className="app" data-theme={theme}>
 <header><div className="brand"><b>♞</b><div><h1>Chess Review</h1><p>Stockfish-powered game analysis</p></div></div><button onClick={()=>setTheme(theme==="dark"?"light":"dark")}>Toggle theme</button></header>
 <main><section className="hero"><small>YOUR PERSONAL CHESS LAB</small><h2>Understand every move.</h2><p>Import your Chess.com games or PGN. Analyze positions locally with Stockfish 19.</p></section>
 <section className="imports">
 <div className="panel"><h3>Chess.com import</h3><div className="row"><input value={username} onChange={e=>setUsername(e.target.value)} placeholder="Chess.com username" onKeyDown={e=>e.key==="Enter"&&fetchGames()}/><button className="primary" disabled={busy} onClick={fetchGames}>Fetch games</button></div><p className="muted">Reads public monthly archives. No password needed. {archives?archives+" archives found.":""}</p></div>
 <div className="panel"><h3>PGN import</h3><textarea value={pgn} onChange={e=>setPgn(e.target.value)} placeholder="Paste PGN here…"/><div className="row"><input type="file" accept=".pgn,text/plain" onChange={e=>e.target.files?.[0]?.text().then(load)}/><button className="primary" onClick={()=>load(pgn)}>Load PGN</button></div></div></section>
 {error&&<div className="error">{error}</div>}<div className="status">{status} {busy&&progress+"%"}</div>
 <section className="workspace"><div className="panel"><div className="players"><b>{selected?.white||"White"}</b><span>vs</span><b>{selected?.black||"Black"}</b></div><div className="boardWrap"><div className="evalBar"><div style={{height:evalNow?Math.max(2,Math.min(98,50+evalNow.cp/80))+"%":"50%"}}/></div><div className="board">{board?board.flatMap((row,r)=>row.map((sq,c)=>{const light=(r+c)%2===0;const last=!!current&&(current.includes(String.fromCharCode(97+c)+(8-r)));return <div key={r+"-"+c} className={"square "+(light?"light":"dark")+(last?" last":"")}>{sq&&<span className={sq.color==="w"?"whitePiece":"blackPiece"}>{pieces[sq.color+sq.type]}</span>}{c===0&&<i>{8-r}</i>}{r===7&&<em>{String.fromCharCode(97+c)}</em>}</div>})):<div className="empty">Load a game to begin</div>}</div></div>
 <div className="controls"><button onClick={()=>setPly(0)}>⏮</button><button onClick={()=>setPly(Math.max(0,ply-1))}>←</button><span>{ply} / {moveNames.length}</span><button onClick={()=>setPly(Math.min(moveNames.length,ply+1))}>→</button><button onClick={()=>setPly(moveNames.length)}>⏭</button></div><p className="muted">{evalNow?"Evaluation: "+(evalNow.cp/100).toFixed(2):"Engine evaluation appears after analysis."}</p></div>
 <div className="panel"><h3>Game review</h3><div className="row"><label>Depth <select value={depth} onChange={e=>setDepth(Number(e.target.value))}><option value="10">10</option><option value="14">14</option><option value="18">18</option><option value="22">22</option><option value="26">26</option></select></label><button className="primary" disabled={!selected||busy} onClick={analyze}>Analyze game</button><button disabled={!busy} onClick={()=>{cancel.current=true;worker.current?.postMessage("stop");}}>Stop</button></div>{busy&&<div className="progress"><span style={{width:progress+"%"}}/></div>}
 <div className="moves">{moveNames.map((m,i)=><button key={i} className={ply===i+1?"active":""} onClick={()=>setPly(i+1)}>{Math.floor(i/2)+1}{i%2===0?".":"…"} {m} {labels[i]&&<span className={"moveBadge "+labels[i].toLowerCase()} title={labels[i]}>{moveIcon(labels[i])&&<i>{moveIcon(labels[i])}</i>}{labels[i]}</span>}</button>)}</div>
 <div className="moveLegend"><span className="brilliant">✦ Brilliant</span><span className="blunder">‼ Blunder</span><span className="mistake">! Mistake</span><span className="inaccuracy">?! Inaccuracy</span></div>
 {current&&<div className="details"><b>Move {Math.ceil(ply/2)}: {current}</b>{scores[ply-1]?.best&&<p>Engine best move: {scores[ply-1].best}</p>}{scores[ply-1]?.pv?.length>0&&<p className="muted">Line: {scores[ply-1].pv.slice(0,8).join(" ")}</p>}</div>}
 <p className="muted">Move labels are evaluation-loss estimates, not Chess.com proprietary classifications.</p></div></section>
 <section className="panel library"><div className="row"><h3>Game library ({games.length})</h3><input value={filter} onChange={e=>setFilter(e.target.value)} placeholder="Search players or dates"/></div>{filtered.length?filtered.map(g=><button className="game" key={g.id} onClick={()=>{setSelected(g);setPgn(g.pgn);setPly(0);setScores([]);setLabels([]);}}><b>{g.white} vs {g.black}</b><span>{g.date} · {g.speed} · {g.result}</span></button>):<p className="muted">No games yet. Fetch a username or import PGN.</p>}</section>
 <footer>Reviews are not artificially capped. Analysis speed and maximum practical depth depend on your device. Chess.com accuracy is proprietary; this app reports its own engine-based estimates.</footer>
 </main></div>;
}
export default App;
