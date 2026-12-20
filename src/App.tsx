import { useEffect, useMemo, useRef, useState } from "react";
import { Chess } from "chess.js";
import { openingBook, findOpening, getPositionBook } from "@chess-openings/eco.json";
import { loadGames, saveGames, loadAnalysis, saveAnalysis } from "./storage";
import { fetchChessComGames } from "./chessCom";

type Game = { id:string; pgn:string; white:string; black:string; date:string; result:string; speed:string };
type Score = { cp:number; mate:number|null; best:string; pv:string[]; depth:number; terminal?:"checkmate"|"draw"|null; winner?:"w"|"b"|null };
type Opening = { name:string; eco:string; moves:string };
type EngineLine = {cp:number;mate:number|null;best:string;pv:string[];depth:number;rank:number};
type MoveReview = { loss:number; winLoss:number; bestMove:string; bestPv:string[]; playedPv:string[]; best:Score; played:Score; alternatives:EngineLine[] };
let openingDataPromise:Promise<{data:any;positions:any}>|null=null;
async function getOpeningData(){
 if(!openingDataPromise) openingDataPromise=openingBook().then(data=>({data,positions:getPositionBook(data)})).catch(error=>{openingDataPromise=null;throw error;});
 return openingDataPromise;
}
function whiteWinPercent(cp:number){const bounded=Math.max(-1200,Math.min(1200,cp));return 100/(1+Math.pow(10,-bounded/400));}
function uci(move:any){return move.from+move.to+(move.promotion||"");}
const STORE="chess-review-games-v1";
const LIBRARY_PAGE_SIZE=50;
const pieces:Record<string,string>={wk:"♔",wq:"♕",wr:"♖",wb:"♗",wn:"♘",wp:"♙",bk:"♚",bq:"♛",br:"♜",bb:"♝",bn:"♞",bp:"♟"};
export function chessComResult(whiteResult?:string,blackResult?:string){
 if(whiteResult==="win")return "1-0";
 if(blackResult==="win")return "0-1";
 const draws=new Set(["agreed","repetition","stalemate","insufficient","50move","timevsinsufficient","draw"]);
 return draws.has(whiteResult||"")||draws.has(blackResult||"")?"1/2-1/2":"*";
}
function fromPgn(pgn:string):Game {
 const c=new Chess(); c.loadPgn(pgn); const h=c.getHeaders();
 return {id:crypto.randomUUID(),pgn,white:h.White||"White",black:h.Black||"Black",date:h.Date||"",result:h.Result||"*",speed:h.TimeControl||"Unknown"};
}
export function positions(pgn:string) {
 const c=new Chess(); c.loadPgn(pgn);
 const headers=c.getHeaders();
 const verbose=c.history({verbose:true});
 const sans=verbose.map(m=>m.san);
 // PGNs with SetUp/FEN headers must be replayed from their supplied position.
 const replay=new Chess(headers.FEN || undefined);
 const fens=[replay.fen()];
 const terminal=[{type:null,winner:null} as {type:"checkmate"|"draw"|null;winner:"w"|"b"|null}];
 for(const san of sans){
  replay.move(san);
  fens.push(replay.fen());
  terminal.push(replay.isCheckmate()
   ?{type:"checkmate",winner:replay.turn()==="w"?"b":"w"}
   :replay.isDraw()?{type:"draw",winner:null}:{type:null,winner:null});
 }
 return {fens,moves:sans,moveDetails:verbose.map(m=>({from:m.from,to:m.to,uci:uci(m)})),terminal};
}
function scoreToMoverCp(score:Score){
 if(score.mate!==null)return score.mate>0?30000-Math.abs(score.mate)*100:-30000+Math.abs(score.mate)*100;
 return score.cp;
}
function scoreToWinPercent(score:Score){
 if(score.mate!==null)return score.mate>0?100:0;
 return whiteWinPercent(score.cp);
}
const MATERIAL_VALUE:Record<string,number>={p:1,n:3,b:3,r:5,q:9,k:0};
function materialBalance(game:Chess,color:"w"|"b"){
 return game.board().flat().reduce((total,piece)=>total+(piece?(piece.color===color?1:-1)*(MATERIAL_VALUE[piece.type]||0):0),0);
}
export function isNetSacrifice(fen:string,moveUci:string,playedPv:string[]){
 const game=new Chess(fen),mover=game.turn();
 const before=materialBalance(game,mover);
 const first=game.move({from:moveUci.slice(0,2),to:moveUci.slice(2,4),promotion:moveUci[4]});
 if(!first||first.piece==="p"||first.piece==="k")return false;
 let trackedSquare=first.to,wasCaptured=false;
 const line=playedPv[0]===moveUci?playedPv.slice(1):playedPv;
 for(const token of line){
  if(!token||token.length<4)continue;
  let next;
  try{next=game.move({from:token.slice(0,2),to:token.slice(2,4),promotion:token[4]});}catch{break;}
  if(!next)break;
  if(next.color!==mover&&next.to===trackedSquare&&!!next.captured)wasCaptured=true;
  else if(next.color===mover&&next.from===trackedSquare)trackedSquare=next.to;
 }
 return wasCaptured&&before-materialBalance(game,mover)>=1.5;
}
export function isBrilliantMove(fen:string,moveUci:string,review:MoveReview|undefined,forced=false){
 if(!review||forced||review.bestMove!==moveUci||review.winLoss>0.5||!isNetSacrifice(fen,moveUci,review.playedPv))return false;
 // A brilliant sacrifice must still leave the mover with a real advantage.
 if(review.played.mate!==null)return review.played.mate>0;
 return review.played.cp>=100;
}
export function classifyMoves(sans:string[],bookMoves:boolean[],reviews:MoveReview[],fens:string[]) {
 // Replay from the PGN's actual initial position (which may be a FEN setup),
 // rather than assuming every game starts from the standard chess position.
 const replay=new Chess(fens[0]||undefined);
 return sans.map((san,i)=>{
  const legal=replay.moves({verbose:true});
  const move=replay.move(san);
  const review=reviews[i];
  const winLoss=review?.winLoss??100;
  const forced=legal.length===1;
  const brilliant=isBrilliantMove(fens[i],uci(move),review,forced);
  if(replay.isCheckmate())return "Best";
  if(bookMoves[i])return "Book";
  if(brilliant)return "Brilliant";
  if(forced)return "Best";
  if(winLoss<=0.2)return "Best";
  if(winLoss<=0.5)return "Excellent";
  if(winLoss<=1.5)return "Good";
  if(winLoss<=3)return "Average";
  if(winLoss<=6)return "Inaccuracy";
  if(winLoss<=12)return "Mistake";
  return "Blunder";
 }); 
}
function squarePoint(square:string){return {x:(square.charCodeAt(0)-97)*12.5+6.25,y:(8-Number(square[1]))*12.5+6.25};}
function uciArrow(move:string,color:string,kind:string){if(!move||move.length<4)return null;const a=squarePoint(move.slice(0,2)),b=squarePoint(move.slice(2,4));return {x1:a.x,y1:a.y,x2:b.x,y2:b.y,color,kind};}
function moveSan(fen:string,moveUci:string){
 try{const game=new Chess(fen);const m=game.move({from:moveUci.slice(0,2),to:moveUci.slice(2,4),promotion:moveUci[4]});return m?.san||moveUci;}catch{return moveUci;}
}
export function legalAttackers(fen:string,target:string,color:"w"|"b"){
 const fields=fen.split(/\s+/);fields[1]=color;
 try{
  const probe=new Chess(fields.join(" "));
  const occupant=probe.get(target as any);
  if(occupant?.color===color)probe.remove(target as any);
  return probe.attackers(target as any,color).filter(from=>
   probe.moves({square:from,verbose:true}).some(move=>move.to===target)
  );
 }catch{return [];}
}
export function threatsAfterMove(fen:string){
 const game=new Chess(fen),attacker=game.turn(),targets=attacker==="w"?"b":"w";
 const out:{from:string;to:string;piece:string;target:string;targetPiece:string;attackers:number;defenders:number}[]=[];
 game.board().forEach((row,r)=>row.forEach((piece,file)=>{
  if(!piece||piece.color!==targets)return;
  const to=String.fromCharCode(97+file)+(8-r);
  const attackers=legalAttackers(fen,to,attacker);
  const defenders=legalAttackers(fen,to,targets);
  // Count only legal attacks and legal recaptures, excluding pinned pieces.
  if(!game.isCheck()&&attackers.length<=defenders.length)return;
  attackers.forEach(from=>{
   const source=game.get(from);
   if(source)out.push({from,to,piece:source.type,target:to,targetPiece:piece.type,attackers:attackers.length,defenders:defenders.length});
  });
 }));
 const value=(piece:string)=>({k:100,q:9,r:5,b:3,n:3,p:1} as Record<string,number>)[piece]||0;
 // Put the most important and least defended targets first; limit clutter on the board.
 out.sort((a,b)=>(value(b.targetPiece)-value(a.targetPiece))||(a.defenders-b.defenders)||(b.attackers-a.attackers));
 return out.slice(0,3);
}
function pieceName(type:string){
 return ({p:"pawn",n:"knight",b:"bishop",r:"rook",q:"queen",k:"king"} as Record<string,string>)[type]||"piece";
}
function tacticalTargets(fen:string,attacker:"w"|"b"){
 const game=new Chess(fen),targetColor=attacker==="w"?"b":"w";
 const values:Record<string,number>={p:1,n:3,b:3,r:5,q:9,k:0};
 const targets:{square:string;piece:string;attackers:number;defenders:number;value:number}[]=[];
 game.board().forEach((row,r)=>row.forEach((piece,file)=>{
  if(!piece||piece.color!==targetColor||piece.type==="k")return;
  const square=String.fromCharCode(97+file)+(8-r);
  const attackers=legalAttackers(fen,square,attacker).length;
  const defenders=legalAttackers(fen,square,targetColor).length;
  if(attackers>0&&attackers>defenders)targets.push({square,piece:piece.type,attackers,defenders,value:values[piece.type]||0});
 }));
 return targets.sort((a,b)=>b.value-a.value||a.defenders-b.defenders);
}
export function describeMoveImpact(fen:string,moveUci:string,actor:"you"|"opponent"){
 if(!moveUci||moveUci.length<4)return "";
 try{
  const game=new Chess(fen),movingColor=game.turn();
  const moved=game.move({from:moveUci.slice(0,2),to:moveUci.slice(2,4),promotion:moveUci[4]});
  if(!moved)return "";
  const statements:string[]=[];
  const victim=actor==="opponent"?"your":"the opponent's";
  if(moved.san.includes("#"))statements.push("delivers checkmate");
  else if(moved.san.includes("+"))statements.push("gives check");
  if(moved.captured)statements.push("captures "+victim+" "+pieceName(moved.captured)+" on "+moved.to);
  if(moved.promotion)statements.push("promotes to a "+pieceName(moved.promotion));
  if(game.isCheckmate())return moved.san+" "+statements.join(" and ")+".";
  const targets=tacticalTargets(game.fen(),movingColor);
  const top=targets[0];
  if(top)statements.push("creates a legal attack on "+victim+" "+pieceName(top.piece)+" at "+top.square+(top.defenders===0?", which is undefended":", with "+top.attackers+" attacker(s) against "+top.defenders+" defender(s)"));
  const checks=game.moves({verbose:true}).filter(m=>m.san.includes("+")||m.san.includes("#"));
  if(moved.san.includes("+")===false&&checks.length>0)statements.push("allows the opponent "+checks.length+" legal checking continuation(s)");
  return statements.length?moved.san+" "+statements.join("; ")+".":"";
 }catch{return "";}
}
export function explainReview(fen:string,move:string,review:MoveReview|undefined,label:string){
 const playedSan=moveSan(fen,move);
 if(!review||!review.bestMove)return "You played "+playedSan+". Run Analyze game to get Stockfish's best-move comparison.";
 const bestSan=moveSan(fen,review.bestMove);
 const afterPlayed=new Chess(fen);
 const played=afterPlayed.move({from:move.slice(0,2),to:move.slice(2,4),promotion:move[4]});
 if(!played)return "This move could not be replayed. Reload the PGN and analyse again.";
 const sentences=[ "You played "+playedSan+". Stockfish's top choice was "+bestSan+"." ];
 if(played.san.includes("#"))sentences.push("That is checkmate.");
 else if(played.san.includes("+"))sentences.push("Your move gives check.");
 if(played.captured)sentences.push("You captured a "+pieceName(played.captured)+".");
 const mover=fen.split(/\s+/)[1] as "w"|"b";
 const opponent=mover==="w"?"b":"w";
 const before=tacticalTargets(fen,opponent);
 const after=tacticalTargets(afterPlayed.fen(),opponent);
 const newlyAttacked=after.find(t=>!before.some(old=>old.square===t.square&&old.piece===t.piece));
 const replyUci=review.playedPv[0]===move?review.playedPv[1]||"":review.playedPv[0]||"";
 if(newlyAttacked){
  sentences.push("The move leaves your "+pieceName(newlyAttacked.piece)+" on "+newlyAttacked.square+" under attack"+(newlyAttacked.defenders===0?" with no defender.":"."));
 }else if(replyUci){
  const reply=describeMoveImpact(afterPlayed.fen(),replyUci,"opponent");
  if(reply)sentences.push("The strongest reply is "+reply);
 }
 const bestImpact=describeMoveImpact(fen,review.bestMove,"you");
 if(bestImpact&&sentences.length<3)sentences.push("Why "+bestSan+" is better: "+bestImpact);
 const cost=(review.loss/100).toFixed(2);
 sentences.push("Engine cost: "+cost+" pawns ("+review.winLoss.toFixed(1)+"% expected-score loss).");
 if(label==="Blunder"||label==="Mistake")sentences.push("Tip: check your opponent's checks, captures and threats before moving.");
 return sentences.slice(0,4).join(" ");
}

function moveInsights(fen:string,moveUci:string,loss:number){
 const game=new Chess(fen);
 const legal=game.moves({verbose:true});
 const move=legal.find(m=>uci(m)===moveUci);
 if(!move)return [];
 const tags:string[]=[];
 const mover=game.turn();
 const enemy=mover==="w"?"b":"w";
 const vulnerable:string[]=[];
 game.board().forEach((row,r)=>row.forEach((piece,file)=>{
  if(!piece||piece.color!==mover||piece.type==="k")return;
  const square=String.fromCharCode(97+file)+(8-r);
  const attacks=legalAttackers(game.fen(),square,enemy).length;
  const guards=legalAttackers(game.fen(),square,mover).length;
  if(attacks>0&&guards<attacks)vulnerable.push(square);
 }));
 if(legal.length===1)tags.push("Forced move");
 if(game.isCheck())tags.push("Check evasion");
 game.move(moveUci);
 if(move.captured)tags.push("Capture");
 if(move.promotion)tags.push("Promotion");
 if(game.isCheckmate())tags.push("Checkmate");
 else if(game.isCheck())tags.push("Check");
 const value=({p:1,n:3,b:3,r:5,q:9,k:100} as Record<string,number>)[move.piece]||0;
 const attacked=legalAttackers(game.fen(),move.to,enemy).length;
 const defended=legalAttackers(game.fen(),move.to,mover).length;
 if(!game.isCheckmate()&&value>=3&&attacked>defended&&loss<=25)tags.push("Sound sacrifice");
 const defensive= vulnerable.some(square=>{
  const target=square===move.from?move.to:square;
  const piece=game.get(target as any);
  if(!piece||piece.color!==mover)return false;
  const enemyAttacks=legalAttackers(game.fen(),target,enemy).length;
  const friendlyDefenders=legalAttackers(game.fen(),target,mover).length;
  return enemyAttacks===0||friendlyDefenders>=enemyAttacks;
 });
 if(defensive)tags.push("Defensive resource");
 const createsMajorThreat=game.board().some((row,r)=>row.some((piece,file)=>{
  if(!piece||piece.color!==enemy||(piece.type!=="q"&&piece.type!=="r"))return false;
  const square=String.fromCharCode(97+file)+(8-r);
  return legalAttackers(game.fen(),square,mover).includes(move.to)&&legalAttackers(game.fen(),square,mover).length>legalAttackers(game.fen(),square,enemy).length;
 }));
 if(createsMajorThreat)tags.push("Creates threat");
 return tags;
}
function moveIcon(label:string) {
 return ({Book:"📖",Brilliant:"✦",Best:"✓",Excellent:"★",Good:"＋",Average:"=",Blunder:"‼",Mistake:"!",Inaccuracy:"?!"} as Record<string,string>)[label]||"";
}
function App(){
 const [username,setUsername]=useState(""); const [games,setGames]=useState<Game[]>([]);
 const [selected,setSelected]=useState<Game|null>(null); const [pgn,setPgn]=useState("");
 const [status,setStatus]=useState("Ready"); const [error,setError]=useState("");
 const [busy,setBusy]=useState(false); const [progress,setProgress]=useState(0);
 const [depth,setDepth]=useState(14); const [scores,setScores]=useState<Score[]>([]);
 const [labels,setLabels]=useState<string[]>([]); const [moveLosses,setMoveLosses]=useState<number[]>([]); const [moveReviews,setMoveReviews]=useState<MoveReview[]>([]); const [openingAtPly,setOpeningAtPly]=useState<(Opening|null)[]>([]); const [ply,setPly]=useState(0);
 const [filter,setFilter]=useState(""); const [theme,setTheme]=useState("dark");
 const [page,setPage]=useState(0); const [archives,setArchives]=useState(0);
 const [storageReady,setStorageReady]=useState(false); const [analysisReady,setAnalysisReady]=useState(false);
 const [analysisGameId,setAnalysisGameId]=useState<string|null>(null);
 const [analysisDepth,setAnalysisDepth]=useState<number|null>(null);
 const worker=useRef<Worker|null>(null);
 const cancel=useRef(false); const pending=useRef<((s:Score)=>void)|null>(null);
 const latest=useRef<Score>({cp:0,mate:null,best:"",pv:[],depth:0});
 const latestLines=useRef<Record<number,EngineLine>>({});
 useEffect(()=>{
  let active=true;
  loadGames<Game>().then(data=>{if(active)setGames(data);}).catch(()=>{
   try{const legacy=JSON.parse(localStorage.getItem(STORE)||"[]");if(active&&Array.isArray(legacy))setGames(legacy);}catch{}
   if(active)setError("Local database could not be opened. Your existing browser storage was checked; try another browser if games do not appear.");
  }).finally(()=>{if(active)setStorageReady(true);});
  return ()=>{active=false;};
 },[]);
 useEffect(()=>{
  if(!storageReady)return;
  saveGames(games).catch(()=>{
   try{localStorage.setItem(STORE,JSON.stringify(games));}
   catch{setError("Could not save the game library. Check available browser storage.");}
  });
 },[games,storageReady]);
 useEffect(()=>{
  if(!selected)return;
  let active=true;
  setAnalysisReady(false);setAnalysisGameId(null);
  loadAnalysis(selected.id).then(snapshot=>{
   if(!active)return;
   setScores((snapshot?.scores||[]) as Score[]);
   setLabels(snapshot?.labels||[]);
   setMoveLosses(snapshot?.moveLosses||[]);
   setMoveReviews((snapshot?.moveReviews||[]) as MoveReview[]);
   setOpeningAtPly((snapshot?.openingAtPly||[]) as (Opening|null)[]);
   setAnalysisDepth(snapshot?.depth??null);
   setAnalysisGameId(selected.id);
   if(snapshot)setStatus("Restored saved analysis. Continue analysis to resume unfinished work.");
  }).catch(()=>{if(active)setAnalysisDepth(null);}).finally(()=>{if(active)setAnalysisReady(true);});
  return ()=>{active=false;};
 },[selected?.id]);
 useEffect(()=>{
  if(!selected||!analysisReady||analysisGameId!==selected.id)return;
  saveAnalysis({gameId:selected.id,depth:analysisDepth??depth,scores,labels,moveLosses,moveReviews,openingAtPly,updatedAt:Date.now()})
   .catch(()=>setError("Could not save this analysis locally."));
 },[selected?.id,analysisReady,analysisGameId,analysisDepth,depth,scores,labels,moveLosses,moveReviews,openingAtPly]);
 useEffect(()=>()=>worker.current?.terminate(),[]);
 const gamePositions=useMemo(()=>selected?positions(selected.pgn):null,[selected]);
 const board=useMemo(()=>gamePositions?new Chess(gamePositions.fens[Math.min(ply,gamePositions.fens.length-1)]).board():null,[gamePositions,ply]);
 const ensureEngine=()=>new Promise<void>((resolve,reject)=>{
  if(worker.current){resolve();return;}
  setStatus("Loading Stockfish 19 WASM…");
  const w=new Worker("/engine/stockfish-19-lite-single.js"); worker.current=w;
  const timeout=window.setTimeout(()=>{
   if(worker.current===w){w.terminate();worker.current=null;}
   reject(new Error("Stockfish initialization timed out. Please retry analysis."));
  },30000);
  w.onerror=()=>{
   clearTimeout(timeout);
   if(worker.current===w)worker.current=null;
   w.terminate();
   reject(new Error("Stockfish worker failed to load. Please retry analysis."));
  };
  w.onmessage=(e:MessageEvent<string>)=>{
   const line=String(e.data);
   if(line==="uciok"){w.postMessage("setoption name MultiPV value 3");w.postMessage("isready");}
   if(line==="readyok"){clearTimeout(timeout);setStatus("Stockfish 19 ready");resolve();}
   if(line.startsWith("info ")&&!/\b(?:lowerbound|upperbound)\b/.test(line)){
    const cp=Number(line.match(/score cp (-?\d+)/)?.[1]||0);
    const mate=line.match(/score mate (-?\d+)/);
    const pv=line.match(/pv (.+)$/)?.[1]?.trim().split(/\s+/)||[];
    const infoDepth=Number(line.match(/depth (\d+)/)?.[1]||0);
    const rank=Number(line.match(/multipv (\d+)/)?.[1]||1);
    if(infoDepth>=latest.current.depth&&rank===1)latest.current={cp:mate?Math.sign(Number(mate[1]))*10000:cp,mate:mate?Number(mate[1]):null,best:pv[0]||"",pv,depth:infoDepth};
    const previous=latestLines.current[rank];
    if(!previous||infoDepth>=previous.depth)latestLines.current[rank]={cp:mate?Math.sign(Number(mate[1]))*10000:cp,mate:mate?Number(mate[1]):null,best:pv[0]||"",pv,depth:infoDepth,rank};
   }
   if(line.startsWith("bestmove ")){pending.current?.({...latest.current,best:line.split(/\s+/)[1]||"",lines:Object.values(latestLines.current).sort((a,b)=>a.rank-b.rank)} as Score);pending.current=null;}
  };
  w.postMessage("uci");
 });
 const search=(fen:string,searchMove?:string)=>new Promise<Score>((resolve,reject)=>{
  if(!worker.current){reject(new Error("Engine is not ready. Run analysis again."));return;}
  latest.current={cp:0,mate:null,best:"",pv:[],depth:0};latestLines.current={};
  let timeout:number;
  const finish=(score:Score)=>{clearTimeout(timeout);resolve(score);};
  timeout=window.setTimeout(()=>{
   if(pending.current===finish)pending.current=null;
   worker.current?.postMessage("stop");
   reject(new Error("Stockfish search timed out. Try a lower depth or run analysis again."));
  },120000);
  pending.current=finish;
  worker.current.postMessage("position fen "+fen);
  worker.current.postMessage("go depth "+depth+(searchMove?" searchmoves "+searchMove:""));
 });
 const fetchGames=async()=>{
  if(!username.trim())return;
  setBusy(true);setError("");setStatus("Fetching Chess.com archives with automatic retries…");
  try{
   const result=await fetchChessComGames(username);
   setArchives(result.archives);
   const found:Game[]=result.games.map(g=>({id:g.uuid||g.url||crypto.randomUUID(),pgn:g.pgn||"",white:g.white?.username||"White",black:g.black?.username||"Black",date:g.end_time?new Date(g.end_time*1000).toISOString().slice(0,10):"",result:chessComResult(g.white?.result,g.black?.result),speed:g.time_class||"Unknown"}));
   setGames(old=>{
    const merged=new Map(old.map(game=>[game.id,game]));
    for(const game of found)merged.set(game.id,game);
    return [...merged.values()].sort((a,b)=>b.date.localeCompare(a.date));
   });
   setPage(0);
   if(result.failedArchives.length){
    setError(result.failedArchives.length+" of "+result.archives+" monthly archives could not be fetched after retries. Previously saved games were kept; try importing again later.");
    setStatus("Partial import — "+found.length+" games received; history may be incomplete.");
   }else setStatus("Loaded "+found.length+" games from "+result.archives+" monthly archives.");
  }catch(e){setError(e instanceof Error?e.message:"Game import failed. PGN import is still available.");setStatus("Import failed");}
  finally{setBusy(false);}
 };
 const load=(text:string)=>{
  try{const g=fromPgn(text);setSelected(g);setPgn(text);setScores([]);setLabels([]);setMoveLosses([]);setMoveReviews([]);setOpeningAtPly([]);setPly(g.pgn?1:0);setGames(old=>[g,...old.filter(x=>x.pgn!==text)]);setError("");setStatus("Game loaded.");}
  catch(e){setError(e instanceof Error?e.message:"Invalid PGN");}
 };
 const analyze=async()=>{
  if(!gamePositions)return;
  cancel.current=false;setBusy(true);setError("");setProgress(0);
  const resume=analysisDepth===depth&&moveReviews.length>0&&moveReviews.length<gamePositions.moves.length&&scores.length>=moveReviews.length+1;
  const startIndex=resume?moveReviews.length:0;
  const all:Score[]=resume?[...scores]:[];
  const losses:number[]=resume?[...moveLosses]:[];
  const reviews:MoveReview[]=resume?[...moveReviews]:[];
  if(!resume){setScores([]);setLabels([]);setMoveLosses([]);setMoveReviews([]);setOpeningAtPly([]);}
  setAnalysisDepth(depth);
  try{
   await ensureEngine();
   let bookMoves:boolean[]=gamePositions.moves.map(()=>false);let openings:(Opening|null)[]=gamePositions.fens.map(()=>null);
   try{setStatus("Loading ECO opening database…");const book=await getOpeningData();openings=gamePositions.fens.map(fen=>findOpening(book.data,fen,book.positions)||null);bookMoves=gamePositions.moves.map((_,i)=>!!openings[i+1]);setOpeningAtPly(openings);}catch{setStatus("Opening database unavailable; continuing engine analysis.");}
   for(let i=startIndex;i<gamePositions.moves.length;i++){
    if(cancel.current)break;
    const terminal=gamePositions.terminal[i];
    if(terminal.type==="checkmate"||terminal.type==="draw"){
     all.push({cp:terminal.type==="checkmate"?(terminal.winner==="w"?30000:-30000):0,mate:null,best:"",pv:[],depth:0,terminal:terminal.type,winner:terminal.winner});
     break;
    }
    const best=await search(gamePositions.fens[i]);
    const played=await search(gamePositions.fens[i],gamePositions.moveDetails[i].uci);
    const turn=gamePositions.fens[i].split(" ")[1];
    const bestMover=scoreToMoverCp(best);
    const playedMover=scoreToMoverCp(played);
    const loss=Math.max(0,bestMover-playedMover);
    const winLoss=Math.max(0,scoreToWinPercent(best)-scoreToWinPercent(played));
    losses.push(loss);
    reviews.push({loss,winLoss,bestMove:best.best,bestPv:best.pv,playedPv:played.pv,best,played,alternatives:(best as Score&{lines?:EngineLine[]}).lines||[]});
    // Keep scores aligned with board plies: index 0 is the starting position,
    // index 1 is after move 1, and so on. The first unrestricted search is
    // also the starting-position evaluation.
    if(i===0)all.push({...best,cp:turn==="w"?best.cp:-best.cp,mate:best.mate===null?null:(turn==="w"?best.mate:-best.mate),terminal:null,winner:null});
    // After each move, show the evaluation of the position that was actually reached.
    all.push({...played,cp:turn==="w"?played.cp:-played.cp,mate:played.mate===null?null:(turn==="w"?played.mate:-played.mate),terminal:null,winner:null});
    setScores([...all]);
    setMoveLosses([...losses]);
    setMoveReviews([...reviews]);
    setLabels(classifyMoves(gamePositions.moves.slice(0,reviews.length),bookMoves.slice(0,reviews.length),reviews,gamePositions.fens));
    setProgress(Math.round((i+1)/(gamePositions.moves.length+1)*100));
   }
   if(!cancel.current&&all.length===gamePositions.fens.length){
    const terminal=gamePositions.terminal[gamePositions.moves.length];
    if(terminal.type==="checkmate"){
     all[all.length-1]={cp:terminal.winner==="w"?30000:-30000,mate:null,best:"",pv:[],depth:0,terminal:"checkmate",winner:terminal.winner};
    }else if(terminal.type==="draw"){
     all[all.length-1]={cp:0,mate:null,best:"",pv:[],depth:0,terminal:"draw",winner:null};
    }
    setScores(all);
   }
   if(!cancel.current&&reviews.length===gamePositions.moves.length){
    setMoveLosses(losses);
    setMoveReviews(reviews);
    setLabels(classifyMoves(gamePositions.moves,bookMoves,reviews,gamePositions.fens));
    setStatus("Review complete — "+all.length+" positions analyzed.");
   }else setStatus("Analysis stopped. Start again to rerun.");
  }catch(e){setError(e instanceof Error?e.message:"Stockfish failed.");setStatus("Analysis failed");}
  finally{setBusy(false);}
 };
 const filtered=games.filter(g=>(g.white+" "+g.black+" "+g.date).toLowerCase().includes(filter.toLowerCase()));
 const pageCount=Math.max(1,Math.ceil(filtered.length/LIBRARY_PAGE_SIZE));
 const visibleGames=filtered.slice(page*LIBRARY_PAGE_SIZE,(page+1)*LIBRARY_PAGE_SIZE);
 const moveNames=gamePositions?.moves||[];
 const current=ply?moveNames[ply-1]:null;
 const evalNow=scores[ply];
 const currentDetail=ply?gamePositions?.moveDetails[ply-1]:null;
 const currentLabel=ply?labels[ply-1]:null;
 const currentOpening=openingAtPly[ply]||null;
 const currentInsights=ply&&gamePositions?moveInsights(gamePositions.fens[ply-1],gamePositions.moveDetails[ply-1].uci,moveLosses[ply-1]??10000):[];
 const currentReview=ply?moveReviews[ply-1]:undefined;
 const currentThreats=ply&&gamePositions?threatsAfterMove(gamePositions.fens[ply]):[];
 const boardArrows=[
  currentDetail?uciArrow(currentDetail.uci,"#38bdf8","played"):null,
  currentReview&&currentDetail&&currentReview.bestMove!==currentDetail.uci?uciArrow(currentReview.bestMove,"#4ade80","best"):null,
  currentReview?.playedPv[1]?uciArrow(currentReview.playedPv[1],"#fb7185","reply"):null,
  ...currentThreats.map(t=>uciArrow(t.from+t.to,"#fbbf24","threat"))
 ].filter(Boolean) as {x1:number;y1:number;x2:number;y2:number;color:string;kind:string}[];
 const whitePercent=evalNow?.terminal==="checkmate"?(evalNow.winner==="w"?100:0):evalNow?whiteWinPercent(evalNow.cp):50;
 const graphPoints=scores.map((score,i)=>({x:scores.length<=1?50:8+i*84/(scores.length-1),y:92-whiteWinPercent(score.cp)*0.84}));
 const graphPolyline=graphPoints.map(point=>point.x+","+point.y).join(" ");
 const reviewSummary=moveReviews.length?([0,1] as const).map(color=>{
  const indexes=moveReviews.map((_,i)=>i).filter(i=>i%2===color);
  const avgLoss=indexes.length?indexes.reduce((sum,i)=>sum+moveReviews[i].winLoss,0)/indexes.length:0;
  const mistakes=indexes.filter(i=>["Inaccuracy","Mistake","Blunder"].includes(labels[i])).length;
  const blunders=indexes.filter(i=>labels[i]==="Blunder").length;
  return {name:color===0?(selected?.white||"White"):(selected?.black||"Black"),moves:indexes.length,score:Math.max(0,100-avgLoss),mistakes,blunders};
 }):[];
 const criticalMoments=moveReviews.map((review,i)=>({i,review,label:labels[i]})).filter(x=>x.review.winLoss>=3).sort((a,b)=>b.review.winLoss-a.review.winLoss).slice(0,5);
 return <div className="app" data-theme={theme}>
 <header><div className="brand"><b>♞</b><div><h1>Chess Review</h1><p>Stockfish-powered game analysis</p></div></div><button onClick={()=>setTheme(theme==="dark"?"light":"dark")}>Toggle theme</button></header>
 <main><section className="hero"><small>YOUR PERSONAL CHESS LAB</small><h2>Understand every move.</h2><p>Import your Chess.com games or PGN. Analyze positions locally with Stockfish 19.</p></section>
 <section className="imports">
 <div className="panel"><h3>Chess.com import</h3><div className="row"><input value={username} onChange={e=>setUsername(e.target.value)} placeholder="Chess.com username" onKeyDown={e=>e.key==="Enter"&&fetchGames()}/><button className="primary" disabled={busy} onClick={fetchGames}>Fetch games</button></div><p className="muted">Reads public monthly archives. No password needed. {archives?archives+" archives found.":""}</p></div>
 <div className="panel"><h3>PGN import</h3><textarea value={pgn} onChange={e=>setPgn(e.target.value)} placeholder="Paste PGN here…"/><div className="row"><input type="file" accept=".pgn,text/plain" onChange={e=>e.target.files?.[0]?.text().then(load)}/><button className="primary" onClick={()=>load(pgn)}>Load PGN</button></div></div></section>
 {error&&<div className="error">{error}</div>}<div className="status">{status} {busy&&progress+"%"}</div>
 <section className="panel moveCoach">
 <h3>Move-by-move explanation</h3>
 {current&&gamePositions?<div className="details"><b>Move {Math.ceil(ply/2)}: {current}</b>
 {currentLabel&&<span className={"moveBadge "+currentLabel.toLowerCase()}>{moveIcon(currentLabel)} {currentLabel}</span>}
 {currentInsights.length>0&&<div className="insightTags">{currentInsights.map(tag=><span key={tag}>{tag}</span>)}</div>}
 <div className="reviewExplanation"><b>What happened in this position?</b><p>{explainReview(gamePositions.fens[ply-1],gamePositions.moveDetails[ply-1].uci,currentReview,currentLabel||"Unrated")}</p>
 {currentReview&&<div className="reviewMetrics"><span>Best move: <b>{moveSan(gamePositions.fens[ply-1],currentReview.bestMove)}</b></span><span>Centipawn loss: <b>{(currentReview.loss/100).toFixed(2)} pawns</b></span><span>Win-probability loss: <b>{currentReview.winLoss.toFixed(2)}%</b></span></div>}
 </div>
 {currentThreats.length>0&&<div className="threatPanel"><b>Threats in this position</b><p className="muted">Yellow arrows show attacks on insufficiently defended pieces.</p>{currentThreats.map((t,i)=><p key={i}>{pieceName(t.piece)} on {t.from} attacks {pieceName(t.targetPiece)} on {t.target}{t.defenders===0?" (undefended)":" (attacked more times than defended)"}.</p>)}</div>}
 <div className="arrowLegend"><span><i className="playedDot"/>Played move</span><span><i className="bestDot"/>Engine best move</span><span><i className="replyDot"/>Engine reply</span><span><i className="threatDot"/>Threat</span></div>
 </div>:<p className="muted">Choose a move from the move list or use the board navigation. Run Analyze game to see Stockfish explanations and tactical arrows.</p>}
 </section>

 <section className="workspace"><div className="panel"><div className="players"><b>{selected?.white||"White"}</b><span>vs</span><b>{selected?.black||"Black"}</b></div><div className="boardInsight">{current&&<><span className={"moveBadge "+(currentLabel||"").toLowerCase()}>{moveIcon(currentLabel||"")} {currentLabel||"Move"}</span><b>{currentDetail?.from} → {currentDetail?.to}</b>{currentOpening&&<small>{currentOpening.name} · {currentOpening.eco}</small>}</>}</div><div className="boardWrap"><div className="evalBar"><div style={{height:whitePercent+"%"}}/></div><div className="board">{board?board.flatMap((row,r)=>row.map((sq,c)=>{const light=(r+c)%2===0;const square=String.fromCharCode(97+c)+(8-r);const lastFrom=currentDetail?.from===square;const lastTo=currentDetail?.to===square;return <div key={r+"-"+c} className={"square "+(light?"light":"dark")+(lastFrom?" lastFrom":"")+(lastTo?" lastTo":"")}>{sq&&<span className={sq.color==="w"?"whitePiece":"blackPiece"}>{pieces[sq.color+sq.type]}</span>}{c===0&&<i>{8-r}</i>}{r===7&&<em>{String.fromCharCode(97+c)}</em>}</div>})):<div className="empty">Load a game to begin</div>}
 {board&&boardArrows.length>0&&<svg className="boardArrows" viewBox="0 0 100 100" aria-label="Engine move and tactical threat arrows"><defs>
 <marker id="arrow-played" markerWidth="5" markerHeight="5" refX="4" refY="2.5" orient="auto"><path d="M0 0 L5 2.5 L0 5 Z" fill="#38bdf8"/></marker>
 <marker id="arrow-best" markerWidth="5" markerHeight="5" refX="4" refY="2.5" orient="auto"><path d="M0 0 L5 2.5 L0 5 Z" fill="#4ade80"/></marker>
 <marker id="arrow-reply" markerWidth="5" markerHeight="5" refX="4" refY="2.5" orient="auto"><path d="M0 0 L5 2.5 L0 5 Z" fill="#fb7185"/></marker>
 <marker id="arrow-threat" markerWidth="5" markerHeight="5" refX="4" refY="2.5" orient="auto"><path d="M0 0 L5 2.5 L0 5 Z" fill="#fbbf24"/></marker>
 </defs>{boardArrows.map((arrow,i)=><line key={i} x1={arrow.x1} y1={arrow.y1} x2={arrow.x2} y2={arrow.y2} stroke={arrow.color} strokeWidth="2.8" strokeLinecap="round" markerEnd={"url(#arrow-"+arrow.kind+")"} opacity="1"/>)}</svg>}
 </div></div>
 {scores.length>1&&<div className="evaluationGraph"><div className="graphHeading"><b>Evaluation graph</b><span>White advantage ↑ · Black advantage ↓</span></div><svg viewBox="0 0 100 100" role="img" aria-label="Game evaluation graph"><line x1="0" y1="50" x2="100" y2="50" stroke="var(--muted)" strokeDasharray="2 2" opacity=".55"/><polyline points={graphPolyline} fill="none" stroke="var(--accent)" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round"/>{graphPoints.map((point,i)=><circle key={i} cx={point.x} cy={point.y} r={i===ply?3.2:1.6} fill={i===ply?"#fbbf24":"var(--accent)"} stroke="var(--panel)" strokeWidth=".8" onClick={()=>setPly(i)} style={{cursor:"pointer"}}><title>{i===0?"Starting position":"After ply "+i}: {scores[i].mate!==null?"Mate "+scores[i].mate:(scores[i].cp/100).toFixed(2)}</title></circle>)}</svg><div className="graphAxis"><span>Start</span><span>End of game</span></div></div>}
 <div className="controls"><button onClick={()=>setPly(0)}>⏮</button><button onClick={()=>setPly(Math.max(0,ply-1))}>←</button><span>{ply} / {moveNames.length}</span><button onClick={()=>setPly(Math.min(moveNames.length,ply+1))}>→</button><button onClick={()=>setPly(moveNames.length)}>⏭</button></div><p className="muted">{evalNow?.terminal==="checkmate"?"Checkmate — "+(evalNow.winner==="w"?"White":"Black")+" wins":evalNow?.terminal==="draw"?"Draw — 0.00":evalNow?(evalNow.mate!==null?"Mate in "+Math.abs(evalNow.mate)+" for "+(evalNow.mate>0?"White":"Black"):(evalNow.cp/100).toFixed(2))+" (White perspective":"Engine evaluation appears after analysis."}</p> </div>
 {reviewSummary.length>0&&<section className="panel gameSummary"><div className="summaryTitle"><div><h3>Game insights</h3><p className="muted">Custom engine-based estimates, not Chess.com accuracy.</p></div><span className="summaryDepth">Depth {depth}</span></div><div className="summaryPlayers">{reviewSummary.map(player=><div className="summaryPlayer" key={player.name}><b>{player.name}</b><strong>{player.score.toFixed(1)}%</strong><small>Estimated accuracy · {player.moves} moves</small><div className="summaryMeter"><span style={{width:player.score+"%"}}/></div><small>{player.mistakes} inaccuracies/mistakes/blunders · {player.blunders} blunders</small></div>)}</div>{criticalMoments.length>0&&<div className="criticalMoments"><b>Critical moments</b>{criticalMoments.map(({i,review,label})=><button key={i} onClick={()=>setPly(i+1)}><span>{Math.floor(i/2)+1}{i%2===0?".":"…"} {moveNames[i]}</span><span className={"moveBadge "+label.toLowerCase()}>{label}</span><small>{review.winLoss.toFixed(1)} percentage points lost</small></button>)}</div>}</section>}

 <div className="panel"><h3>Game review</h3><div className="row"><label>Depth <select value={depth} onChange={e=>setDepth(Number(e.target.value))}><option value="10">10</option><option value="14">14</option><option value="18">18</option><option value="22">22</option><option value="26">26</option></select></label><button className="primary" disabled={!selected||busy} onClick={analyze}>Analyze game</button><button disabled={!busy} onClick={()=>{cancel.current=true;worker.current?.postMessage("stop");}}>Stop</button></div>{busy&&<div className="progress"><span style={{width:progress+"%"}}/></div>}
 <div className="moves">{moveNames.map((m,i)=><button key={i} className={ply===i+1?"active":""} onClick={()=>setPly(i+1)}>{Math.floor(i/2)+1}{i%2===0?".":"…"} {m} {moveReviews[i]?.bestMove&&<span className="bestMoveHint">Best: {moveSan(gamePositions!.fens[i],moveReviews[i].bestMove)}</span>} {labels[i]&&<span className={"moveBadge "+labels[i].toLowerCase()} title={labels[i]}>{moveIcon(labels[i])&&<i>{moveIcon(labels[i])}</i>}{labels[i]}</span>}</button>)}</div>
 <div className="moveLegend"><span className="book">📖 Book</span><span className="brilliant">✦ Brilliant</span><span className="best">✓ Best</span><span className="excellent">★ Excellent</span><span className="good">＋ Good</span><span className="average">= Average</span><span className="blunder">‼ Blunder</span><span className="mistake">! Mistake</span><span className="inaccuracy">?! Inaccuracy</span></div>

 <p className="muted">Move labels estimate expected-score loss from Stockfish analysis; they are not Chess.com proprietary classifications.</p></div></section>

 <section className="panel library"><div className="row"><h3>Game library ({games.length})</h3><input value={filter} onChange={e=>{setFilter(e.target.value);setPage(0);}} placeholder="Search players or dates"/></div>{filtered.length?visibleGames.map(g=><button className="game" key={g.id} onClick={()=>{setSelected(g);setPgn(g.pgn);setPly(1);}}><b>{g.white} vs {g.black}</b><span>{g.date} · {g.speed} · {g.result}</span></button>):<p className="muted">No games yet. Fetch a username or import PGN.</p>}{filtered.length>LIBRARY_PAGE_SIZE&&<div className="row libraryPagination"><button disabled={page===0} onClick={()=>setPage(p=>Math.max(0,p-1))}>Previous</button><span>Page {page+1} of {pageCount} · {filtered.length} games</span><button disabled={page+1>=pageCount} onClick={()=>setPage(p=>Math.min(pageCount-1,p+1))}>Next</button></div>}</section>
 <footer>Reviews are not artificially capped. Analysis speed and maximum practical depth depend on your device. Chess.com accuracy is proprietary; this app reports its own engine-based estimates.</footer>
 </main></div>;
}
export default App;
