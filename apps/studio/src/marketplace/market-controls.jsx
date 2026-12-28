import React, {useEffect, useId, useRef, useState} from "react";
import {ArrowDownWideNarrow, Boxes, Building2, Check, ChevronDown, Search, SlidersHorizontal, Star, X} from "lucide-react";
import {modelOrders,orders} from "./market-ranking.js";
import claude from "../../assets/models/claude.svg";
import "./company-mark.css";

import alibaba from "../../assets/marketplace/alibaba.svg";
import amazon from "../../assets/marketplace/amazon.svg";
import deepseek from "../../assets/marketplace/deepseek.svg";
import doubao from "../../assets/marketplace/doubao.svg";
import flux from "../../assets/marketplace/flux.svg";
import google from "../../assets/marketplace/google.svg";
import ideogram from "../../assets/marketplace/ideogram.svg";
import kling from "../../assets/marketplace/kling.svg";
import meituan from "../../assets/marketplace/meituan.svg";
import meta from "../../assets/marketplace/meta.svg";
import midjourney from "../../assets/marketplace/midjourney.svg";
import minimax from "../../assets/marketplace/minimax.svg";
import mistral from "../../assets/marketplace/mistral.svg";
import moonshot from "../../assets/marketplace/moonshot.svg";
import novelai from "../../assets/marketplace/novelai.svg";
import openai from "../../assets/marketplace/openai.svg";
import sakana from "../../assets/marketplace/sakana.svg";
import stepfun from "../../assets/marketplace/stepfun.svg";
import tencent from "../../assets/marketplace/tencent.svg";
import vidu from "../../assets/marketplace/vidu.svg";
import xai from "../../assets/marketplace/xai.svg";
import xiaomi from "../../assets/marketplace/xiaomi.svg";
import zhipu from "../../assets/marketplace/zhipu.svg";
const marks={alibaba,amazon,deepseek,doubao,flux,google,ideogram,kling,meituan,meta,midjourney,minimax,mistral,moonshot,novelai,openai,sakana,stepfun,tencent,vidu,xai,xiaomi,zhipu};
const aliases = {blackforestlabs:"flux",gemini:"google",kimi:"moonshot",qwen:"alibaba",mistralai:"mistral",zhipuai:"zhipu",metallama:"meta"};
const properNames = {tencent:"Tencent",XIAOMI:"Xiaomi",MeiTuan:"Meituan",MidJourney:"Midjourney"};
export const company = name => Object.hasOwn(properNames,name) ? properNames[name] : name;

export function CompanyMark({name,modelId}) {
  const slug = String(name).toLowerCase().replace(/[^a-z0-9]/g,"");
  const icon = Object.hasOwn(aliases,slug) ? aliases[slug] : slug;
  const src = /^(anthropic|claude)$/.test(slug) || /^claude-/i.test(modelId) ? claude :
    Object.hasOwn(marks,icon) ? marks[icon] : null;
  return <span className="mk-logo" aria-hidden="true">
    {src ? <img alt="" src={src} width="20" height="20"/> :
      <span>{String(name || "?").slice(0,2).toUpperCase()}</span>}
  </span>;
}

export function Menu({label, value, options, onChange, icon:Icon, search, logos, caption, align="left"}) {
  const [open,setOpen] = useState(false);
  const [term,setTerm] = useState("");
  const [active,setActive] = useState(0);
  const root=useRef(null), trigger=useRef(null), panel=useRef(null);
  const id=useId();
  const matches=term ? options.filter(([,text])=>text.toLowerCase().includes(term.toLowerCase().trim())) : options;
  const selected=options.find(([key])=>key===value);
  function dismiss(focus=false){
    setOpen(false);
    if(focus)trigger.current?.focus({preventScroll:true});
  }
  function expand(){
    setActive(Math.max(0,options.findIndex(([key])=>key===value)));
    setTerm("");
    setOpen(true);
  }
  function choose(option){
    if(!option)return;
    onChange(option[0]);
    dismiss(true);
  }
  useEffect(()=>{
    if(!open)return;
    const outside=event=>{if(!root.current?.contains(event.target))setOpen(false)};
    document.addEventListener("pointerdown",outside);
    const target=panel.current.querySelector("input")||panel.current.querySelector('[role="listbox"]');
    target.focus({preventScroll:true});
    return ()=>document.removeEventListener("pointerdown",outside);
  },[open]);
  useEffect(()=>{
    if(open)document.getElementById(id+"-"+active)?.scrollIntoView({block:"nearest"});
  },[open,active,id]);
  function navigate(event){
    if(event.key==="Escape"){event.stopPropagation();event.preventDefault();dismiss(true);return}
    if(event.key==="Enter"||(!search&&event.key===" ")){event.preventDefault();choose(matches[active]);return}
    const keys={ArrowDown:1,ArrowUp:-1};
    if(Object.hasOwn(keys,event.key)){
      event.preventDefault();
      setActive(i=>(i+keys[event.key]+matches.length)%Math.max(matches.length,1));
    }
    if(!search&&["Home","End"].includes(event.key)){
      event.preventDefault();
      setActive(event.key==="Home"?0:matches.length-1);
    }
  }
  const focused=matches[active]?id+"-"+active:undefined;
  return <div className={"mk-menu mk-"+align} ref={root}
    onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setOpen(false)}}>
    <button type="button" className="mk-control" ref={trigger} aria-label={label} title={label}
      aria-haspopup="listbox" aria-controls={open?id:undefined} aria-expanded={open}
      onKeyDown={e=>{if(e.key==="ArrowDown"||e.key==="ArrowUp"){e.preventDefault();expand()}}}
      onClick={()=>open?dismiss():expand()}>
      {logos&&value?<CompanyMark name={value}/>:Icon&&<Icon size={16}/>}
      {caption?<><span className="mk-sort-caption">{caption}</span><span className="mk-sort-current">{selected?.[1]}</span></>:<span>{selected?.[1]||label}</span>}<ChevronDown className="mk-chevron" size={14}/>
    </button>
    {open&&<div className="mk-pop" ref={panel} onKeyDown={navigate}>
      {search&&<div className="mk-find"><Search size={15}/><input role="combobox" value={term} aria-expanded="true" aria-label={search} placeholder={search}
        aria-autocomplete="list" aria-controls={id} aria-activedescendant={focused} onChange={e=>{setTerm(e.target.value);setActive(0)}}/></div>}
      <div id={id} role="listbox" aria-label={label} tabIndex={search?undefined:0} aria-activedescendant={search?undefined:focused}>
        {matches.map((option,i)=>{
          const [key,text,count]=option;
          return <div key={key} id={id+"-"+i} role="option" aria-selected={key===value} data-active={i===active}
            onMouseDown={e=>e.preventDefault()} onMouseMove={()=>setActive(i)} onClick={()=>choose(option)}>
            {logos&&(key?<CompanyMark name={key}/>:<Building2 size={18}/>)}
            <span>{text}</span>{count!=null&&<small>{count}</small>}{key===value&&<Check size={15}/>}
          </div>;
        })}
        {!matches.length&&<div className="mk-none">No matches</div>}
      </div>
    </div>}
  </div>;
}

export function MarketTools({query,setQuery,providers,provider,setProvider,types,type,setType,saved,setSaved,filters,setFilters,route=false}){
  const [open,setOpen]=useState(false);
  const id=useId();
  const count=Object.values(filters).filter(Boolean).length;
  const update=(key,value)=>setFilters({...filters,[key]:value});
  function limit(key,label,placeholder,max){
    return <label key={key}>{label}<input aria-label={label} type="number" min="0" max={max} step="any" inputMode="decimal" placeholder={placeholder}
      value={filters[key]??""} onChange={e=>update(key,e.target.value)}/></label>;
  }
  function flag(key,label){
    return <label className="mk-check"><input type="checkbox" checked={!!filters[key]} onChange={e=>update(key,e.target.checked)}/>{label}</label>;
  }
  return <>
    <div className="mk-tools">
      <div className="mk-find">
        <Search size={17}/><input type="search" aria-label={route?"Search suppliers and routes":"Search marketplace"} autoComplete="off"
          placeholder={route?"Search suppliers or routes":"Search models or providers"} value={query} onChange={e=>setQuery(e.target.value)}/>
        {query&&<button type="button" onClick={()=>setQuery("")} aria-label="Clear search"><X size={15}/></button>}
      </div>
      {providers&&<Menu label="Provider" options={[["","All providers"],...providers.map(([brand,total])=>[brand,company(brand),total])]}
        value={provider} onChange={setProvider} icon={Building2} logos search="Find a provider"/>}
      {types&&<Menu label="Model type" options={[["","All types"],...types.map(t=>[t,t])]}
        value={type} onChange={setType} icon={Boxes} align="right"/>}
      <button type="button" className="mk-control mk-filter" aria-label="Filters" aria-expanded={open} aria-controls={id} onClick={()=>setOpen(!open)}>
        <SlidersHorizontal size={16}/><span>Filters</span>{count>0&&<b>{count}</b>}
      </button>
      {!route&&<button type="button" className="mk-control mk-favorite" aria-label="Favorites only" title="Favorites only"
        aria-pressed={saved} onClick={()=>setSaved(!saved)}><Star size={17} fill={saved?"currentColor":"none"}/></button>}
    </div>
    {open&&<div className="mk-filters" id={id}>
      <div className="mk-fields">
        {!route&&<label>Billing unit<select value={filters.unit||""} onChange={e=>update("unit",e.target.value)}>
          <option value="">All billing units</option><option value="per_1m_tokens">Per 1M tokens</option>
          <option value="per_request">Per request</option><option value="per_second">Per second</option>
        </select></label>}
        {limit("maxPrice","Max blended or media rate","USD")}
        {limit("maxInput","Max input / 1M","USD")}
        {limit("maxOutput","Max output / 1M","USD")}
        {!route&&limit("minContext","Min context","Tokens")}
        {!route&&limit("minParameters","Min parameters","Billions")}
        {!route&&limit("minOutputLimit","Min output limit","Tokens")}
        {limit("minSuccess","Min success · 24h","%",100)}
        {limit("minTraffic","Min calls · 24h","Requests")}
        {limit("maxResponse","Max response","Seconds")}
        {limit("minSpeed","Min generation speed","Tokens / sec")}
        <label>Last measured<select value={filters.maxAge||""} onChange={e=>update("maxAge",e.target.value)}>
          <option value="">Any time</option><option value="5">Within 5 minutes</option><option value="60">Within 1 hour</option>
          <option value="1440">Within 24 hours</option>
        </select></label>
      </div>
      <div className="mk-flags">{!route&&flag("api","API-ready only")}{flag("cache","Cached input")}{flag("guarantee","Authenticity guarantee")}{flag("priced","Quoted prices only")}{route&&flag("quoted","Current quote only")}
        <button type="button" className="mk-link" onClick={()=>setFilters({})}>Clear filters</button>
      </div>
    </div>}
  </>;
}

export function SortChoices({order,change,route=false}){
  const options=route?orders:modelOrders;
  const presets=options.slice(0,route?3:4);
  return <div className="mk-sort">
    <div className="mk-presets" role="group" aria-label="Quick sort">
      {presets.map(([key,text])=><button key={key} type="button" aria-pressed={order===key}
        onClick={()=>change(key)}>{text}</button>)}
    </div>
    <Menu icon={ArrowDownWideNarrow} align="right" label={route?"Sort routes":"Sort models"} value={order} onChange={change}
      options={options} caption={presets.some(([key])=>key===order)?"More sorts":null}/>
  </div>;
}
