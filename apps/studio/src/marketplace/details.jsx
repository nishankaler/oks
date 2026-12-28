import PriceHistory from "./price-history.jsx";
import React, { useState } from "react";
import { Calculator, Copy, LockKeyhole, Star, X } from "lucide-react";
import { money } from "./data";
import { ModelSpecifications } from "./model-specs";
import { formatPercent, modelLabel, modelProviders, useModelStats } from "./pricing";
import { RouteExplorer } from "./marketplace";
import { ModelAction } from "./model-action";
import { sampleLabel } from "./market-ranking.js";
import {isAbliteratedModel} from "./model-access.js";
import { CompanyMark, company } from "./market-controls";
import "./catalog.css";
import {count,defaultTokenUsage,estimateTokenCost,isApiReady} from "./token-estimate.js";

const fields = [
  ["input","Input"],["output","Output"],["cached","Cached input"],
];
const exactNumber=new Intl.NumberFormat("en-US",{maximumFractionDigits:0});
const decimalNumber=new Intl.NumberFormat("en-US",{maximumFractionDigits:2});
const formatCount=value=>value==null?"—":exactNumber.format(value);
const formatSpeed=value=>value==null?"—":decimalNumber.format(value)+" tok/s";
const formatDuration=value=>value==null?"—":decimalNumber.format(value/1000)+" s";
const formatTime=value=>value?new Date(value).toLocaleString("en-US"):"—";
const mediaUnit=quote=>quote?.unit==="per_second"?"second":"request";

function MediaPrice({quote}) {
  return <span className="comparison-price media-price"><strong className="rate-number">{money(quote?.price)}{quote?.price!=null&&<small> / {mediaUnit(quote)}</small>}</strong>{quote?.baseLabel&&<span className="direct-price">{quote.baseLabel}</span>}</span>;
}

function MediaCalculator({quote}) {
  const options=quote.videoOptions||[];
  const [selected,setSelected]=useState(options.find(option=>option.base)?.key||options[0]?.key||"");
  const [quantity,setQuantity]=useState(quote.unit==="per_second"?"5":"1");
  const option=options.find(item=>item.key===selected);
  const units=Math.max(count(quantity),option?.minimumSeconds??quote.minimumSeconds??0);
  return <section className="price-calc">
    <div className="row between"><h3>Estimate media cost</h3><Calculator size={18}/></div>
    <div className="calc-fields media-calc-fields">
      {options.length>0&&<label>Video configuration<select value={selected} onChange={e=>setSelected(e.target.value)}>{options.map(item=><option key={item.key} value={item.key}>{item.label}</option>)}</select></label>}
      <label>{quote.unit==="per_second"?"Output seconds":"Requests"}<input type="number" min="0" step="1" value={quantity} onChange={e=>setQuantity(e.target.value)}/></label>
    </div>
    <div className="calc-total"><span>Estimated cost</span><strong>{money(units*(option?.price??quote.price))} USD</strong></div>
    {option?.minimumSeconds>0&&<p className="fineprint">Minimum billable duration {option.minimumSeconds} seconds.</p>}
    {option?.inputSecondsRatio>0&&<p className="fineprint">Video input duration can add to the estimated charge.</p>}
  </section>;
}

export function PriceCalculator({model,quote,apiReady=isApiReady(model,quote)}) {
  const inputOnly=model.type==="Embedding";
  const {input:initialInput,output:initialOutput}=defaultTokenUsage(model,quote,apiReady);
  const [input,setInput]=useState(String(initialInput)),[output,setOutput]=useState(String(initialOutput)),[cache,setCache]=useState("0");
  const {inputCount,outputCount,openkeyCost}=estimateTokenCost(model,quote,{input,output,cache});
  return <section className="price-calc">
    <div className="row between"><h3>Estimate token cost</h3><Calculator size={18}/></div>
    <div className="calc-fields">
      <label>Input tokens<input aria-label="Input tokens" type="number" min="0" step="1" value={input} onChange={e=>setInput(e.target.value)}/></label>
      <label>Output tokens<input aria-label="Output tokens" type="number" min="0" step="1" value={output} disabled={inputOnly} onChange={e=>setOutput(e.target.value)}/></label>
      <label>Cached input tokens<input aria-label="Cached input tokens" type="number" min="0" max={inputCount} step="1" value={cache} disabled={quote.cached==null} onChange={e=>setCache(e.target.value)}/></label>
    </div>
    {(model.maxInput&&inputCount>model.maxInput||model.context&&inputCount+outputCount>model.context||model.maxOutput&&outputCount>(model.extendedOutput??model.maxOutput))&&<p className="rate-note" role="status">This estimate exceeds the provider's published token limit for one request.</p>}
    {openkeyCost!=null?<div className="calc-total"><span>{apiReady?"OpenKey estimate":"Estimated cost"}</span><strong>{money(openkeyCost)} USD</strong></div>:
      <p className="rate-note" role="status">The current quote doesn’t cover this token mix.</p>}
    <p className="fineprint">Excludes taxes, cache writes, tools, storage and other charges.</p>
  </section>;
}

function MetricTile({label,value,note}) {
  return <div className="detail-metric"><span>{label}</span><strong>{value}</strong>{note&&<small>{note}</small>}</div>;
}

function RoutePerformance({model,metrics,details,unverified}) {
  const route=details.data?.routeMetrics||metrics;
  const concurrency=details.data?.concurrency;
  const detection=details.data?.detection;
  if(!route)return null;
  const supplier=details.data?.listings?.find(listing=>listing.quoted);
  const measured=Date.parse(route.lastSampleAt);
  return <section className="performance-panel">
    <div className="row between wrap"><h3>Network performance</h3><span className="small muted">Quoted route and model traffic</span></div>
    <div className="detail-metric-grid">
      {model.type==="Text"&&<MetricTile label="Generation speed" value={formatSpeed(route.tokensPerSecond)}/>}
      <MetricTile label="Median response" value={formatDuration(route.latencyMs)}/>
      {(model.type==="Text"||route.firstTokenMs!=null)&&<MetricTile label={model.type==="Text"?"Time to first token":"Initial response"} value={formatDuration(route.firstTokenMs)} note={route.firstTokenWindow}/>}
      <MetricTile label="24h success" value={formatPercent(route.success24h)}/>
      <MetricTile label="Last measured" value={Number.isFinite(measured)?sampleLabel((Date.now()-measured)/60000):"—"}
        note={Number.isFinite(measured)?formatTime(measured):null}/>
      {supplier&&<MetricTile label="Quoted supplier" value={supplier.provider} note={supplier.route}/>}
      <MetricTile label="7-day success" value={formatPercent(route.success7d)}/>
      <MetricTile label="Recent success" value={formatPercent(route.recentSuccess)} note={route.samples>0?`${formatCount(route.samples)} requests`:null}/>
      <MetricTile label="Model traffic · 24h" value={formatCount(route.calls24h)} note={`Across ${formatCount(route.trafficReportingRoutes)} reporting routes`}/>
      <MetricTile label={unverified?"Saved routes":"Available routes"} value={formatCount(route.routes)}/>
      <MetricTile label="Quoted route traffic · 24h" value={formatCount(route.routeCalls24h)}/>
      {model.type==="Text"&&<MetricTile label="Cache hit rate · 24h" value={formatPercent(route.cacheHit24h)}/>}
      {concurrency&&<MetricTile label="Active concurrency" value={`${formatCount(concurrency.active)}${concurrency.limit!=null?` / ${formatCount(concurrency.limit)}`:""}`} note={concurrency.approximate?"Approximate current load":null}/>}
      {metrics?.rank!=null&&<MetricTile label="Network usage rank" value={`#${formatCount(metrics.rank)}`}/>}
    </div>
    <div className="route-trust row wrap">
      {route.authenticityGuaranteed!=null&&<span className="badge">{route.authenticityGuaranteed?"Authenticity guarantee":"Guarantee unavailable"}</span>}
      {detection&&<span className="badge">Identity check {detection.status}{detection.score!=null?` · ${formatPercent(detection.score*100)}`:""}</span>}
      {route.rating!=null&&<span className="badge"><Star size={13}/> {route.rating.toFixed(1)} / 5{route.reviews?` · ${formatCount(route.reviews)} reviews`:""}</span>}
      {route.blockRate!=null&&<span className="badge">User block rate {formatPercent(route.blockRate)}</span>}
    </div>
    <p className="fineprint">Traffic is upstream network activity across the model’s reporting routes. {details.loading?"Refreshing additional route details…":details.unavailable?"Additional route details temporarily unavailable.":""}</p>
  </section>;
}

export function ModelDetails({model,quote:catalogQuote,metrics,close,actions,unverified}) {
  const {copy,favorite,toggleFavorite,hasMaxAccess}=actions;
  const [showRoutes,setShowRoutes]=useState(false);
  const details=useModelStats(model.id,!unverified&&Boolean(catalogQuote||metrics?.routes));
  const liveQuote=details.data?.quote;
  const quote=liveQuote===null?null:catalogQuote&&Date.parse(liveQuote?.quotedAt)>=Date.parse(catalogQuote.quotedAt)?liveQuote:catalogQuote;
  const apiReady=!unverified&&isApiReady(model,quote);
  const locked=hasMaxAccess===false&&isAbliteratedModel(model);
  const unchecked=hasMaxAccess===null&&isAbliteratedModel(model);
  const routeCount=details.data?.listings?.length??metrics?.routes;
  const tokenPricing=(quote?.unit||model.unit||"per_1m_tokens")==="per_1m_tokens";
  const name=modelLabel(model,model.name);
  const ref=React.useRef(null);
  React.useLayoutEffect(()=>{
    const dialog=ref.current;
    dialog.showModal();
    return ()=>dialog.close();
  },[]);
  return <dialog ref={ref} className={"model-details"+(showRoutes?" mk-route-modal":"")} aria-label={name+" specifications, pricing and performance"} onCancel={close}
    closedby="any" onClose={close}>
    <div className="row between detail-header"><span className="eyebrow row"><CompanyMark name={model.brand} modelId={model.id}/>{modelProviders(model).map(company).join(" · ")} · {model.type}</span><button className="icon-button" aria-label="Close model details" onClick={close}><X size={19}/></button></div>
    <h2>{name}</h2>
    <div className="row wrap model-id">
      {isAbliteratedModel(model.id)?
        <button className="row model-id-copy" onClick={()=>copy(model.id)}><Copy size={15}/>Copy model ID</button>:
        <><code>{model.id}</code><button className="icon-button" aria-label="Copy model ID" onClick={()=>copy(model.id)}><Copy size={16}/></button></>}
      {model.status!=="Listed"&&<span className="badge">{model.status}</span>}
      {locked&&<span className="badge model-access-lock"><LockKeyhole size={13} aria-hidden="true"/> Locked · Pro or higher</span>}
      {(!locked||!apiReady)&&<span className={"badge "+(apiReady?"success":"")}>{apiReady?"API-ready text":"Comparison only"}</span>}
    </div>
    <ModelSpecifications model={model}/>
    {!unverified&&Boolean(catalogQuote||metrics?.routes)&&<div className="mk-presets mk-detail-tabs" role="group" aria-label="Model details">
      <button aria-pressed={!showRoutes} onClick={()=>setShowRoutes(false)}>Pricing<span> & performance</span></button>
      <button aria-pressed={showRoutes} onClick={()=>setShowRoutes(true)}>Compare suppliers{routeCount?" ("+formatCount(routeCount)+")":""}</button>
    </div>}
    {showRoutes&&!unverified?<RouteExplorer model={model} details={details}/>:<>
    <section className="openkey-rates">
      <div className="row between wrap"><h3>{apiReady?"OpenKey pricing":"Marketplace pricing"}</h3><span className="small muted">USD / {tokenPricing?"1M tokens":mediaUnit(quote||model)}</span></div>
      {quote?<>{tokenPricing?<div className="rate-grid">{fields.map(([key,label])=><div key={key}><span>{label}</span><strong>{money(quote[key])}</strong></div>)}</div>:<div className="media-detail-price"><MediaPrice quote={quote}/>{quote.videoOptions?.length>1&&<div className="media-options">{quote.videoOptions.map(option=><div className="row between" key={option.key}><span>{option.label}</span><strong>{money(option.price)} / s</strong></div>)}</div>}</div>}
      {quote.cacheWrite>0&&<div className="cache-writes"><span>OpenKey cache write {money(quote.cacheWrite)} / 1M</span></div>}
      <p className="fineprint">Quoted {formatTime(quote.quotedAt)}.</p></>:<p className="rate-note">An OpenKey quote is currently unavailable for this model.</p>}
      {unverified?<p className="rate-note" role="status">Current availability could not be verified. Saved rates are for comparison only.</p>:apiReady?<p className="rate-note">
        {unchecked?"Verify your membership in Marketplace to use this model.":locked?"This model requires Pro or higher.":actions.connected.has(model.id)?"Available in Studio.":"Buy a prepaid key with your OpenKey wallet to use this model in Studio."}
      </p>:<p className="rate-note">{model.type!=="Text"?"This model is available for price comparison. OpenKey's gateway currently supports text completions.":model.status==="Deprecated"?"This deprecated model remains available for price comparison.":"A callable text route requires an available quote with positive input and output rates."}</p>}
    </section>
    <RoutePerformance model={model} metrics={metrics} details={details} unverified={unverified}/>
    <PriceHistory key={"history-"+model.id} loading={details.loading} data={details.data?.model===model.id ? details.data : null}/>
    {quote&&(tokenPricing?<PriceCalculator model={model} quote={quote} apiReady={apiReady} key={model.id}/>:<MediaCalculator quote={quote}/>)}
    </>}
    <div className="actions detail-actions">
      <button className="button outline" onClick={()=>toggleFavorite(model.id)}><Star size={16} fill={favorite.includes(model.id)?"currentColor":"none"}/>{favorite.includes(model.id)?"Saved":"Save"}</button>
      {apiReady&&!locked&&!unchecked&&actions.connected.has(model.id)&&<button className="button outline" onClick={()=>actions.buyModel(model)}>Buy another key</button>}
      {apiReady&&!locked&&<ModelAction model={model} actions={actions}/>}
    </div>
  </dialog>;
}
