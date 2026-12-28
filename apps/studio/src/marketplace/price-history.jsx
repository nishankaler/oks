import React, { useState } from "react";
import { priceEvents } from "./price-series.js";
import { formatPercent } from "./pricing.js";

const usd = value => value == null ? "—" : "$" + value.toLocaleString("en-US",{maximumFractionDigits:6});
const stamp = point =>
  (point.before ? "Before " : "") + new Date(point.time).toISOString().slice(0,19).replace("T"," ");
const labels = {input:"Input",output:"Output",cached:"Cached input",price:"Price"};

export default function PriceHistory({data,loading}) {
  const [field,setField] = useState("input");
  const token = data?.quote?.unit === "per_1m_tokens";
  const unit = token ? "1M tokens" : data?.quote?.unit === "per_second" ? "second" : "request";
  const history = data?.priceHistory;
  const series = (token ? ["input","output","cached"] : ["price"])
    .map(key => ({key,events:priceEvents(history ?? [],key)}))
    .filter(row => row.events.length);
  const active = series.find(row => row.key === field) ?? series[0];
  return <section className="performance-panel price-history">
    <h3>Recent price changes</h3>
    {!active ? <div className="muted small" role="status">{loading ? "Loading price history…" :
      history == null ? "Price history is unavailable for this model." : "No effective prices recorded for this route."}</div> : <>
      <div className="row between wrap">
        {series.length>1 ? <div className="history-switch" role="group" aria-label="Price type">
          {series.map(({key})=><button key={key} aria-pressed={active.key===key} onClick={()=>setField(key)}>{labels[key]}</button>)}
        </div> : <strong>{labels[active.key]}</strong>}
        <small className="muted">USD / {unit}</small>
      </div>
      <Plot key={active.key} events={active.events}/>
      <small className="muted">Default route · Historical rates with today’s markup. Prices are connected in update order.</small>
      <details><summary>Rate history ({active.events.length})</summary>
        <div className="history-scroll"><table>
          <thead><tr><th>Effective (UTC)</th><th>Before</th><th>After</th></tr></thead>
          <tbody>{[...active.events].reverse().map((p,i)=><tr key={i}><td>{stamp(p)}</td><td>{usd(p.open)}</td><td>{usd(p.close)}</td></tr>)}</tbody>
        </table></div>
      </details>
    </>}
  </section>;
}

function Plot({events}) {
  const [cursor,setCursor] = useState(null);
  const first = events[0];
  const points = first.open == null ? events : [
    { ...first, before:true, open:null, close:first.open }, ...events
  ];
  const n = points.length;
  const index = Math.max(0,Math.min(cursor ?? n-1,n-1));
  const point = points[index];
  const low = Math.min(...points.map(p=>p.close));
  const high = Math.max(...points.map(p=>p.close));
  const y = value => high===low ? 85 : 155-140*(value-low)/(high-low);
  const x = i => (n===1 ? 50 : 3+94*i/(n-1))+"%";
  const delta = point.open>0 ? (point.close-point.open)/point.open*100 : null;
  function inspect(e) {
    const rect = e.currentTarget.getBoundingClientRect();
    const fraction = (e.clientX-rect.left)/rect.width;
    setCursor(Math.round((fraction-.03)/.94*(n-1)));
  }
  function navigate(e) {
    const next = {ArrowLeft:index-1,ArrowRight:index+1,Home:0,End:n-1}[e.key];
    if(next==null)return;
    e.preventDefault();
    setCursor(Math.min(n-1,Math.max(0,next)));
  }
  return <div>
    <div className="row between wrap">
      <div className="row"><strong className="history-value">{usd(point.close)}</strong>
        {delta!=null && <b style={{color:delta>0?"var(--success)":delta<0?"var(--danger)":"var(--muted)"}}>
          {formatPercent(delta,{signed:true})}
        </b>}
      </div>
      <small className="muted">{stamp(point)} UTC</small>
    </div>
    <div className="row wrap muted history-readout">
      {point.before ? "Previous rate" : point.open==null ? "First observed price" : usd(point.open)+" → "+usd(point.close)}
    </div>
    <div className="history-graph">
      <div className="history-axis">{(low===high?[low]:[high,low]).map(v=><span key={v} style={{top:y(v)}}>{usd(v)}</span>)}</div>
      <svg width="100%" height="170" tabIndex={0} role="slider" aria-label="Inspect prices" aria-valuemin={1} aria-valuemax={n} aria-valuenow={index+1}
        aria-valuetext={stamp(point)+" UTC "+usd(point.close)} onKeyDown={navigate} onPointerMove={inspect} onPointerDown={inspect}
        onPointerLeave={e=>{if(e.pointerType==="mouse")setCursor(null)}}>
        {[15,50,85,120,155].map(v=><line key={v} y1={v} y2={v} x2="100%" stroke="var(--divider)"/>)}
        <line x1={x(index)} x2={x(index)} y2="100%" stroke="var(--muted)" strokeDasharray="3 4"/>
        {points.slice(1).map((p,i)=>
          <line key={i} x1={x(i)} y1={y(points[i].close)} x2={x(i+1)} y2={y(p.close)}
            stroke="var(--primary)" strokeWidth="2.5"/>
        )}
        {points.map((p,i)=>
          <circle key={i} cx={x(i)} cy={y(p.close)} r={index===i?5:Math.min(3,80/n)}
            stroke="var(--primary)" strokeWidth="2.5" fill="var(--canvas)"/>
        )}
      </svg>
    </div>
    <div className="row between muted">{n===1 ? <span>1 recorded update</span> :
      [0,n-1].map(i=><span key={i}>{points[i].before ? "Previous rate" : first.day===points[n-1].day ? stamp(points[i]).slice(11) : points[i].day}</span>)}</div>
  </div>;
}
