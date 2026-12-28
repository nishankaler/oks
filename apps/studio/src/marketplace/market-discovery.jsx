
import React, {useEffect, useMemo, useRef, useState} from "react";
import {
  ArrowRight, ArrowUpRight, ChevronLeft, ChevronRight, ChartNoAxesColumn,
  LockKeyhole, Pause, Play, ShieldCheck, Star, Zap,
} from "lucide-react";
import {money} from "./data";
import {CompanyMark, company} from "./market-controls";
import {rankOffers, savedComparisons, savedTextQuote, trendingModels} from "./market-ranking";
import {formatPercent, modelLabel} from "./pricing";
import {isAbliteratedModel} from "./model-access.js";
import {ModelSummary} from "./model-specs";

import "./market-discovery.css";

const compact = new Intl.NumberFormat("en-US", {notation:"compact", maximumFractionDigits:1});
const decimal = new Intl.NumberFormat("en-US", {maximumFractionDigits:2});
const hues = {anthropic:20, claude:20, openai:166, deepseek:223, zhipu:238, alibaba:265, google:214, xai:218, tencent:204, xiaomi:24};

function Trending({picks, models, actions}) {
  const panel = useRef(null);
  const specId = React.useId();
  const touch = useRef(null);
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const [paused,setPaused] = useState(reduced);
  const [hover,setHover] = useState(false);
  const [visible,setVisible] = useState(true);
  const [selected,setSelected] = useState(picks[0].id);

  // Refresh prices without moving someone off a paused model still in the catalog.
  const slides = [...picks];
  if (paused && !slides.some(item => item.id === selected)) {
    const held = models.find(item => item.id === selected);
    if (held) slides[slides.length - 1] = held;
  }
  const index = Math.max(0, slides.findIndex(item => item.id === selected));
  const row = slides[index];
  const {model,id} = row;
  const total = slides.length;
  const previous = slides[(index + total - 1) % total];
  const next = slides[(index + 1) % total];
  const playing = total > 1 && visible && !paused && !hover;
  const name = modelLabel(model);
  const brand = company(model.brand || model.providers?.[0]);
  const saved = actions.saved.has(id);

  const locked = actions.hasMaxAccess === false && isAbliteratedModel(model);

  useEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const stop = () => { if (motion.matches || reduced) setPaused(true); };
    stop();
    motion.addEventListener("change",stop);
    return () => motion.removeEventListener("change",stop);
  },[reduced]);

  useEffect(() => {
    let inView = true;
    const update = () => setVisible(inView && !document.hidden);
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      update();
    });
    observer.observe(panel.current);
    document.addEventListener("visibilitychange",update);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange",update);
    };
  },[]);

  useEffect(() => {
    if (!playing) return;
    const timer = setTimeout(() => setSelected(next.id),7000);
    return () => clearTimeout(timer);
  },[playing,id,next.id]);

  function select(item) {
    setSelected(item.id);
    setPaused(true);
  }
  function navigate(event) {
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      select(event.key === "ArrowRight" ? next : previous);
    }
  }
  function swipe(event) {
    if (!touch.current || total < 2) return;
    const end = event.changedTouches[0];
    const dx = end.clientX - touch.current.clientX;
    const dy = end.clientY - touch.current.clientY;
    touch.current = null;
    if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy)) select(dx < 0 ? next : previous);
  }

  return <section ref={panel} className="mk-trending" aria-roledescription="carousel" aria-label="Featured models"
    data-reduced={reduced} style={{"--hue":hues[brand?.toLowerCase()] ?? 230}}
    onPointerEnter={e => {if (e.pointerType === "mouse") setHover(true)}}
    onPointerLeave={() => setHover(false)}
    onFocus={e => {if (e.target.matches(":focus-visible") && !e.target.closest(".mk-play")) select(row)}}
    onKeyDown={navigate} onTouchStart={e => {touch.current = e.touches.length === 1 ? e.touches[0] : null}}
    onTouchEnd={swipe} onTouchCancel={() => {touch.current = null}}>
    <div className="mk-trend-copy">
      {(!row.ready || locked) && <div className="mk-trend-meta">
        {!row.ready ? "Saved prices" : <><LockKeyhole size={13} aria-hidden="true"/> Locked · Pro or higher</>}
      </div>}
      <div aria-live={playing ? "off" : "polite"} aria-atomic="true">
        <div key={id} className="mk-slide" role="group" aria-roledescription="slide" aria-label={`${index+1} of ${total}`}>
          <div className="mk-slide-title">
            <h2 className={name.length > 25 ? "is-long" : name.length > 18 ? "is-medium" : ""} title={name}>{name}</h2>
          </div>
          <ModelSummary model={model} id={specId}/>
          <dl className="mk-rates">
            <div><dt>Input / 1M</dt><dd>{money(row.input)}</dd></div>
            <div><dt>Output / 1M</dt><dd>{money(row.output)}</dd></div>
            {row.ready && row.success != null && <div><dt>Success · 24h</dt><dd>{formatPercent(row.success)}</dd></div>}
          </dl>
        </div>
      </div>
      <div className="mk-trend-actions">
        <button className="mk-explore" aria-describedby={specId} onClick={() => {select(row); actions.openModel(model)}}>{row.ready ? "View model" : "View pricing"} <ArrowRight size={17}/></button>
        <button className="mk-round" aria-label={"Favorite " + name} aria-pressed={saved}
          onClick={() => {select(row); actions.toggleFavorite(id)}}><Star size={18} fill={saved ? "currentColor" : "none"}/></button>
      </div>
    </div>
    <div className="mk-orbit">
      {slides.map((item,i) => {
        const offset = (i - index + total) % total;
        const position = offset > total / 2 ? offset - total : offset;
        return <button key={item.id} className="mk-orbit-logo" data-position={position}
          aria-label={(position ? "Show " : "View ") + modelLabel(item.model)}
          title={[company(item.model.brand),modelLabel(item.model)].filter(Boolean).join(" · ")}
          onClick={() => {select(item); if (!position) actions.openModel(model)}}>
          <CompanyMark name={item.model.brand} modelId={item.id}/>
        </button>;
      })}
    </div>
    {total > 1 && <div className="mk-trend-controls">
      <button className="mk-play" aria-label={paused ? "Play carousel" : "Pause carousel"} title={paused ? "Play" : "Pause"}
        onClick={() => {setHover(false); setSelected(id); setPaused(!paused)}}>
        {paused ? <Play size={14} fill="currentColor"/> : <Pause size={14} fill="currentColor"/>}
      </button>
      <div className="mk-trend-dots">
        {slides.map(item => <button key={item.id} aria-current={id === item.id ? "true" : undefined}
          aria-label={"Go to " + modelLabel(item.model)} onClick={() => select(item)}/>)}
      </div>
      <button aria-label="Previous featured model" onClick={() => select(previous)}><ChevronLeft size={18}/></button>
      <button aria-label="Next featured model" onClick={() => select(next)}><ChevronRight size={18}/></button>
    </div>}
  </section>;
}

const leaderboards = [
  {key:"traffic", heading:"Most used", Icon:ChartNoAxesColumn, format:n => compact.format(n) + " calls"},
  {key:"speed", heading:"Fastest generation", Icon:Zap, format:n => decimal.format(n) + " tok/s"},
  {key:"success", heading:"Highest success", Icon:ShieldCheck, format:formatPercent},
];
const fallbackBoards = [
  {key:"input", heading:"Lowest input", format:n => money(n) + " / 1M"},
  {key:"response", heading:"Fastest response", format:n => n < 1000 ? n + " ms" : decimal.format(n/1000) + " s"},
  {key:"output", heading:"Lowest output", format:n => money(n) + " / 1M"},
];

const savedBoards = [
  {...fallbackBoards[0], Icon:ChartNoAxesColumn},
  {...fallbackBoards[2], Icon:Zap},
  {key:"cached", heading:"Lowest cached input", Icon:ShieldCheck, format:n => money(n) + " / 1M"},
];

function leaders(models, key) {
  return rankOffers(models.filter(row => row[key] != null && (row[key] > 0 || key === "cached")),key).slice(0,3);
}

export default function MarketDiscovery({rows,actions,onRank,unverified}) {
  const models = useMemo(() => rows.filter(unverified ? savedTextQuote :
    row => row.ready && row.model.marketListed !== false),[rows,unverified]);
  const picks = useMemo(() => unverified ? savedComparisons(models) : trendingModels(models),[models,unverified]);
  const boards = useMemo(() => (unverified ? savedBoards : leaderboards).map((board,i) => {
    const top = leaders(models,board.key);
    if (unverified || top.length) return {...board, top};
    const fallback = fallbackBoards[i];
    return {...board,...fallback, top:leaders(models,fallback.key)};
  }).filter(board => board.top.length),[models,unverified]);

  if (!picks.length) return null;
  return <>
    <Trending picks={picks} models={models} actions={actions}/>
    {models.length >= 3 && <section className="mk-boards" aria-label="Model rankings">
      {boards.map(({key,heading,Icon,format,top}) =>
        <div key={key} className="mk-board">
          <h2><button onClick={() => onRank(key)} aria-label={"Sort models by " + heading.toLowerCase()}>
            <Icon size={18}/>{heading}
            {(key === "traffic" || key === "success") && <small>24h</small>}
            <ArrowUpRight size={16}/>
          </button></h2>
          {top.map((item,i) => <button className="mk-leader" key={item.id} onClick={() => actions.openModel(item.model)} title={modelLabel(item.model)}>
            <span className="mk-place">{i+1}</span>
            <CompanyMark name={item.model.brand} modelId={item.id}/>
            <span className="mk-leader-name">{modelLabel(item.model)}</span>
            <span className="mk-score">{format(item[key])}</span>
            <ModelSummary model={item.model}/>
            {actions.hasMaxAccess === false && isAbliteratedModel(item.model) && <small className="mk-leader-lock">
              <LockKeyhole size={12} aria-hidden="true"/>Locked · Pro or higher
            </small>}
          </button>)}
        </div>
      )}
    </section>}
  </>;
}
