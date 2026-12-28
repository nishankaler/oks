
import React, {useEffect, useMemo, useRef, useState} from "react";
import {ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Copy, Info, LayoutGrid, List, LockKeyhole, Star} from "lucide-react";
import {money} from "./data";
import {catalogProviders,catalogTypes,defaultPriceEstimate,formatPercent,formatSavings,matchesModel,modelLabel,modelProviders,filterListings} from "./pricing";
import {isApiReady} from "./token-estimate";
import {isAbliteratedModel} from "./model-access.js";
import {CompanyMark,company,MarketTools,SortChoices} from "./market-controls";
import {descending,offer,rankOffers,sampleLabel,withinLimits} from "./market-ranking";
import "./marketplace.css";

import MarketDiscovery from "./market-discovery";
import {ModelAction} from "./model-action";
import {ModelSummary} from "./model-specs";

const compact=new Intl.NumberFormat("en-US",{notation:"compact",maximumFractionDigits:1});
const decimal=new Intl.NumberFormat("en-US",{maximumFractionDigits:2});
const number=n=>n==null?"—":n.toLocaleString("en-US");
const routeCount=n=>number(n)+(n===1?" route":" routes");
const duration=n=>n==null?"—":n<1000?decimal.format(n)+" ms":decimal.format(n/1000)+" s";
const timestamp=new Intl.DateTimeFormat("en-US",{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
const date=n=>{
  const value=new Date(n);
  return Number.isFinite(value.getTime())?timestamp.format(value):undefined;
};
const initial={filters:{},provider:"",type:"",query:"",page:1,saved:false};

function useBrowse(query,order,size){
  const [view,set]=useState({...initial,query,order,size});
  const onPage=React.useCallback(page=>set(old=>old.page===page?old:{...old,page}),[]);
  function change(key){return value=>set(old=>({...old,[key]:value,page:1}))}
  const tools={query:view.query,setQuery:change("query"),filters:view.filters,setFilters:change("filters")};
  const filtered=Boolean(view.query||view.provider||view.type||view.saved||Object.values(view.filters).some(Boolean));
  return {
    view,change,tools,filtered,
    reset:()=>set({...initial,size:view.size,order:view.order}),
    showRanking:(order,unverified)=>set({...initial,size:view.size,order,
      ...(unverified?{type:"Text",filters:{unit:"per_1m_tokens",priced:true}}:{filters:{api:true}})}),
    sort:{order:view.order,change:change("order")},
    paginate:{page:view.page,size:view.size,onSize:change("size"),onPage},
  };
}

function RankingNote({route,showSavings}){
  return <details className="mk-note">
    <summary title="How ranking works"><Info size={14}/><span className={route?"":"mk-sr-only"}>How ranking works</span></summary>
    <div>
      {!route&&<p>The <strong>featured carousel</strong> shows the best value from each provider, then fills any remaining spots by value.</p>}
      {!route&&<p><strong>Featured</strong> places GPT-6.3 Astra first and GPT-6.2 Sol third when available. Other picks rotate across providers. After the first 20 picks, models follow Best value.</p>}
      <p><strong>Best value</strong> puts {route?"priced routes":"API-ready models"} first, then favors at least 95% success in the last 24 hours. Within each group, it prioritizes measurements from the last 5 minutes, hour and day, then the lowest price in each time range.</p>
      <p><strong>Cheapest</strong> compares 750K input and 250K output tokens. Embeddings use input only. Requests and seconds are ranked separately.</p>
      <p>Prices and filters use your current OpenKey rates.</p>
      {showSavings&&<p><strong>Price comparisons</strong> show the discount or premium against the provider’s direct price or a network reference. The example uses up to 100,000 uncached input and 8,192 output tokens within the model’s limits. Embeddings use input only.</p>}
      <p><strong>Highest success</strong> uses the 24-hour success rate, with more calls breaking ties. Response is the median time to complete a request. Freshness is the time since the last measurement. A dash means no data.</p>
    </div>
  </details>;
}

function Pager({total,page,size,onSize,onPage,route}){
  const pages=Math.max(1,Math.ceil(total/size)), current=Math.min(page,pages);
  const label=route?"routes":"models";
  return <div className="mk-pager">
    <span>{number((current-1)*size+1)}–{number(Math.min(total,current*size))} of {number(total)} {label}</span>
    <select aria-label={route?"Routes per page":"Models per page"} value={size} onChange={e=>onSize(Number(e.target.value))}>
      {[10,15,20,25,50,100].map(n=><option key={n} value={n}>{n} rows</option>)}
    </select>
    <button aria-label={"Previous "+label} disabled={current===1} onClick={()=>onPage(current-1)}><ChevronLeft size={17}/></button>
    <span>{current} / {pages}</span>
    <button aria-label={"Next "+label} disabled={current===pages} onClick={()=>onPage(current+1)}><ChevronRight size={17}/></button>
  </div>;
}

function SavingsCell({row,restricted}){
  const label=restricted?"Price vs. reference":"Savings";
  const {comparison}=defaultPriceEstimate(row.model,row.quote);
  if(!comparison)return <td className="mk-savings" data-label={label} title="No comparable price available">—</td>;
  return <td className="mk-savings" data-label={label} title={comparison.description}>
    <span className={"price-difference "+comparison.tone} aria-hidden="true">{restricted?comparison.label:formatSavings(comparison.percent)}</span>
    <span className="mk-sr-only">{comparison.description}</span>
  </td>;
}

function PriceCells({row,cached}){
  if(row.unit==="per_request"||row.unit==="per_second"){
    const options=row.listing?.quote?.videoOptions;
    return <td colSpan={row.listing?3:1} className="mk-media" data-label="Rate">
      {money(row.cost)} <small>per {row.unit==="per_second"?"second":"request"}</small>
      {options?.length>0&&<details className="mk-video-rates">
        <summary>{options.length===1?"Video rate":options.length+" video rates"}</summary>
        {options.map(option=><div key={option.key}>
          <span>{option.label}{option.base?" (base)":""}</span>
          <strong>{money(option.price)}/s</strong>
          {option.minimumSeconds>0&&<small>{option.minimumSeconds}s minimum</small>}
        </div>)}
      </details>}
    </td>;
  }
  function priceCell(label,price){
    return <td className="mk-rate" data-label={label}>{money(price)}</td>;
  }
  return <>
    {row.listing&&priceCell("Input / 1M",row.input)}
    {row.listing&&priceCell("Output / 1M",row.output)}
    {priceCell(cached?"Cached / 1M":"Blended / 1M",cached?row.cached:row.cost)}
  </>;
}

function MarketCategories({abliterated,hasMaxAccess,total,restricted,selectCategory}){
  return <nav className="mk-categories" aria-label="Model categories">
    <button onClick={()=>selectCategory(false)} aria-current={!abliterated?"page":undefined}>All models
      {total!=null&&<span className="mk-category-count">{number(total)}</span>}
    </button>
    <button onClick={()=>selectCategory(true)} aria-current={abliterated?"page":undefined}>Abliterated
      {restricted!=null&&<span className="mk-category-count">{number(restricted)}</span>}
      {hasMaxAccess===false&&<span className="mk-category-lock">
        <LockKeyhole size={13} aria-hidden="true"/><span className="mk-sr-only">Locked. Requires </span>Pro+
      </span>}
    </button>
  </nav>;
}

function LockedModels(){
  return <aside className="mk-locked-models" aria-label="Model access">
    <LockKeyhole size={21} aria-hidden="true"/>
    <div>
      <strong>These models are locked</strong>
      <p>Select “More info” to compare prices and suppliers. Access requires a Pro, Max, Ultra, or Enterprise membership.</p>
    </div>
  </aside>;
}

function Results({rows,browse,route=false,actions,grid=false,onPageChange}){
  const {sort,paginate}=browse;
  const specPrefix=React.useId();
  const {order,change}=sort;
  const size=paginate.size, start=(Math.min(paginate.page,Math.ceil(rows.length/size))-1)*size;
  const cached=route&&(order==="cached"||browse.view.filters.cache);
  const metric=route&&(order==="first"||order==="speed")?order:"response";
  const speed={first:"First token",speed:"Tokens / s",response:"Response"}[metric];
  function header(key,label,className){
    const active=order===key, desc=descending.has(key);
    const Icon=desc?ArrowDown:ArrowUp;
    return <th scope="col" className={className} aria-sort={active?(desc?"descending":"ascending"):"none"}>
      <button onClick={()=>change(active?(route?"value":"featured"):key)}>{label}{active&&<Icon size={13}/>}</button>
    </th>;
  }
  if(!rows.length)return <div className="mk-empty" role="status">
    <strong>No matching {route?"routes":"models"}</strong>
    <button className="mk-link" onClick={browse.reset}>Reset filters</button>
  </div>;
  return <>
    <table className={grid?"mk-table mk-grid":"mk-table"} aria-label={route?"Supplier routes":"Marketplace models"}>
      {rows.some(row=>row.ready)&&<caption>
        <div className="row wrap">
          <span>{actions.atCost?"1× rates":"Standard rates"}{actions.showSavings&&(actions.restrictedOnly?" · Comparison per example request":" · Savings per example request")}</span>

        </div>
      </caption>}
      <thead><tr>{header("name",route?"Supplier route":"Model")}
        {route&&<>{header("input","Input")}{header("output","Output")}</>}
        {header(cached?"cached":"cost",cached?"Cached":"Blended")}
        {actions.showSavings&&<th scope="col" className="mk-savings" title="Estimated price difference per example request">
          {actions.restrictedOnly?"Price vs. reference":"Savings"}
        </th>}
        {header(metric,speed,"mk-speed")}{header("success","Success")}{route&&header("sample","Measured","mk-sample")}
        {!route&&<th scope="col" className="mk-actions" aria-label="Actions"/>}
      </tr></thead>
      <tbody>{rows.slice(start,start+size).map((row,index)=>{
        const specId=specPrefix+"-"+index;
        const {model,id,listing}=row;
        const name=modelLabel(model);
        const restricted=isAbliteratedModel(model);
        const memberRates=restricted&&actions.showRestrictedRates;
        return <tr key={id}>
          <td className="mk-identity">
            {route?<div className="mk-identity-body">
              <strong>{listing.provider}</strong><small>{listing.route}</small>
              {listing.quoted&&<span className="mk-quoted">Current quote</span>}
            </div>:<div className="mk-identity-content">
              <CompanyMark name={model.brand} modelId={model.id}/>
              <div className="mk-identity-body">
                <button className="mk-name" aria-describedby={specId} title={restricted?name:model.id} onClick={()=>actions.openModel(model)}>{name}</button>
                <small>{modelProviders(model).map(company).join(" · ")}
                  {model.type!=="Text"?" · "+model.type:""}{!row.ready?" · Compare only":""}
                  {restricted&&actions.hasMaxAccess===false&&!actions.abliterated&&" · Pro or higher"}
                </small>
                <ModelSummary model={model} id={specId}/>
              </div>
              <button className="mk-copy" aria-label={"Copy model ID for "+name} title="Copy model ID" onClick={()=>actions.copy(id)}><Copy size={14}/></button>
            </div>}
          </td>
          <PriceCells row={row} cached={cached}/>
          {actions.showSavings&&(restricted&&!memberRates?<td className="mk-no-comparison">—</td>:<SavingsCell row={row} restricted={restricted}/>)}
          <td data-label={speed}>{metric==="speed"?number(row.speed):duration(row[metric])}
            {route&&metric==="response"&&row.first!=null&&<small>{duration(row.first)} first token</small>}
          </td>
          <td data-label="Success · 24h">
            {memberRates&&row.success!=null?decimal.format(row.success)+"%":formatPercent(row.success)}
            {route&&row.traffic!=null&&<small title={number(row.traffic)+" calls in 24 hours"}>{compact.format(row.traffic)} calls</small>}
          </td>
          {route?<>
            <td data-label="Measured" title={row.sample?date(row.sample):undefined}>{sampleLabel(row.age)}</td>
          </>:
            <td className="mk-actions"><div>
              <button className="mk-star" aria-label={"Favorite "+name} aria-pressed={actions.saved.has(id)} onClick={()=>actions.toggleFavorite(id)}>
                <Star size={16} fill={actions.saved.has(id)?"currentColor":"none"}/>
              </button>
              <button className="mk-more" aria-label={"More info about "+name} aria-haspopup="dialog" onClick={()=>actions.openModel(model)}>More info</button>
              {row.ready&&<ModelAction model={model} actions={actions} compact/>}
            </div></td>
          }
        </tr>;
      })}</tbody>
    </table>
    <Pager {...paginate} total={rows.length} route={route} onPage={page=>{paginate.onPage(page);onPageChange?.()}}/>
  </>;
}

function RouteResultsBar({browse,total}){
  return <div className="mk-bar">
    <span role="status"><strong>{routeCount(total)}</strong> <span>USD per 1M tokens unless shown · 24h success</span></span>
    {browse.filtered&&<button type="button" className="mk-link" onClick={browse.reset}>Reset filters</button>}
    <RankingNote route/>
  </div>;
}

export function RouteExplorer({model,details,initialOrder}){
  const browse=useBrowse("",!initialOrder||["featured","context","parameters","outputLimit"].includes(initialOrder)?"value":initialOrder,15);
  const {view}=browse;
  const listings=details.data?.listings;

  const rows=useMemo(()=>{
    const now=Date.now();
    return rankOffers(filterListings(listings||[],view.query)
      .map(listing=>offer({model,quote:listing.quote,listing,ready:isApiReady(model,listing.quote)},now))
      .filter(row=>withinLimits(row,view.filters)),view.order);
  },[model,listings,view.query,view.filters,view.order]);
  return <section className="mk-browser mk-routes">
    {!listings?.length?<div className="mk-empty" role="status">
      {details.loading?"Loading supplier routes…":details.unavailable?"Route data is temporarily unavailable. Retrying automatically.":"No supplier routes available."}
    </div>:<>
      <MarketTools {...browse.tools} route/>
      <SortChoices {...browse.sort} route/>
      <RouteResultsBar browse={browse} total={rows.length}/>
      <Results rows={rows} browse={browse} route actions={{atCost:details.data?.atCost}}/>
    </>}
  </section>;
}

export default function Marketplace({catalog,favorite,toggleFavorite,openModel,copy,connected,useModel,buyModel,hasMaxAccess=false,hasMembership=false}){
  const [abliterated,restrict]=useState(false);
  const browse=useBrowse("","featured",20);
  const {view,change}=browse;
  const [grid,setGrid]=useState(false);
  const results=useRef(null);
  const restricted=useMemo(()=>catalog.models.filter(isAbliteratedModel),[catalog.models]);
  const models=abliterated?restricted:catalog.models;
  const providers=useMemo(()=>catalogProviders(models),[models]);
  const types=useMemo(()=>catalogTypes(models),[models]);
  const saved=useMemo(()=>new Set(favorite),[favorite]);
  const unverified=Boolean(catalog.unverified);
  const pending=!catalog.models.length&&catalog.loading;
  const unknownCount=pending||(!catalog.models.length&&unverified);
  const priceStatus=pending?"Loading prices":
    unverified?(catalog.models.length?"Saved prices · Checking availability":"Prices unavailable"):
    catalog.refreshing?"Updating prices":catalog.stale?"Saved prices":"Live prices";
  const offers=useMemo(()=>{
    const now=Date.now();
    return models.map(model=>{
      const quote=catalog.quotes[model.id];
      return offer({model,quote,metrics:catalog.metrics[model.id],ready:!unverified&&isApiReady(model,quote)},now);
    });
  },[catalog,models,unverified]);
  const rows=useMemo(()=>{
    const query=view.query.trim().toLowerCase();
    return rankOffers(offers.filter(row=>
      (!view.saved||saved.has(row.id)) && (!view.filters.api||row.ready) &&
      matchesModel(row.model,{query,provider:view.provider,type:view.type}) && withinLimits(row,view.filters)
    ),view.order);
  },[offers,view.query,view.provider,view.type,view.filters,view.order,view.saved,saved]);
  const restrictedOnly=abliterated||(rows.length>0&&rows.every(row=>isAbliteratedModel(row.model)));
  const allLocked=hasMaxAccess===false&&restrictedOnly;
  const showRestrictedRates=hasMaxAccess===true||hasMembership===true;
  const actions={atCost:catalog.atCost,saved,toggleFavorite,copy,connected,useModel,buyModel,hasMaxAccess,allLocked,abliterated,openModel,
    restrictedOnly,showRestrictedRates,showSavings:!restrictedOnly||showRestrictedRates};
  function showRanking(order){
    browse.showRanking(order,unverified);
    focusResults();
  }
  function focusResults(){
    results.current.focus({preventScroll:true});
    results.current.scrollIntoView({block:"start"});
  }
  useEffect(()=>{
    if(unknownCount)return;
    if(view.type&&!types.includes(view.type))change("type")("");
    if(view.provider&&!providers.some(([p])=>p===view.provider))change("provider")("");
  },[unknownCount,types,providers,view.type,view.provider]);


  return <div className="mk-browser mk-market">

    <MarketCategories abliterated={abliterated} hasMaxAccess={hasMaxAccess}
      selectCategory={value=>{browse.reset();restrict(value)}}
      total={unknownCount?null:catalog.models.length} restricted={unknownCount?null:restricted.length}/>
    {!abliterated&&
      <MarketDiscovery rows={offers} unverified={unverified} actions={actions} onRank={showRanking}/>
    }
    <section className="mk-catalog" ref={results} tabIndex={-1} aria-label="Model catalog">
      <div className="mk-heading">
        <h2>{view.saved?"Favorites":view.filters.api?"API-ready models":browse.filtered?"Results":abliterated?"Models":"All models"}
          {!unknownCount&&<span role="status">{number(rows.length)}</span>}
        </h2>
        {browse.filtered&&rows.length>0&&<button type="button" className="mk-link" onClick={browse.reset}>Reset filters</button>}
        <div className="mk-updated" role="status" title={catalog.checkedAt&&date(catalog.checkedAt)}>
          <i className={catalog.stale||unverified?"mk-stale":""}/>
          {priceStatus}
        </div>
        <div role="group" aria-label="Catalog view" className="mk-layout">
          <button aria-label="List view" title="List view" aria-pressed={!grid} onClick={()=>setGrid(false)}><List size={17}/></button>
          <button aria-label="Grid view" title="Grid view" aria-pressed={grid} onClick={()=>setGrid(true)}><LayoutGrid size={16}/></button>
        </div>
      </div>
      {abliterated&&allLocked&&<LockedModels/>}
      <MarketTools {...browse.tools} providers={providers} types={types} type={view.type} setType={change("type")}
        provider={view.provider} setProvider={change("provider")} saved={view.saved} setSaved={change("saved")}/>
      <div className="mk-sort-line">
        <SortChoices {...browse.sort}/>
        <div className="mk-bar"><span>USD / 1M tokens · 24h success</span><RankingNote showSavings={actions.showSavings}/></div>
      </div>
      {!abliterated&&allLocked&&<LockedModels/>}
      {!models.length?<div className="mk-empty" role="status">
        {pending?"Loading models…":unverified?<><span>Couldn’t load prices. Retrying automatically.</span>
          <button type="button" className="mk-link" onClick={catalog.retry}>Retry now</button></>:"No models are currently available."}
      </div>:
        <Results rows={rows} browse={browse} grid={grid} actions={actions} onPageChange={focusResults}/>}
    </section>
  </div>;
}
