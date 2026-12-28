import {call} from "../ui";
import {useEffect,useMemo,useState} from "react";
import {defaultTokenUsage,estimateTokenCost} from "./token-estimate.js";

export function modelProviders(model){
  return [...new Set([model.brand,...(model.providers||[])].filter(Boolean))];
}

export function catalogProviders(models){
  const counts=new Map();
  for(const model of models){
    for(const provider of modelProviders(model))counts.set(provider,(counts.get(provider)||0)+1);
  }
  return [...counts].sort(([a],[b])=>a.localeCompare(b));
}

export function catalogTypes(models){
  const primary=["Text","Image","Video","Embedding"];
  const types=new Set(models.map(model=>model.type));
  const other=[...types].filter(type=>!primary.includes(type)).sort((a,b)=>a.localeCompare(b));
  return [...primary.filter(type=>types.has(type)),...other];
}

// Some supplier names are raw slugs. Keep the exact ID for copying and requests.
const modelWords = {glm:"GLM", gpt:"GPT", deepseek:"DeepSeek", minimax:"MiniMax", mimo:"MiMo", hy4:"HY4", hy3:"HY3"};
function formattedModelName({id,name=id,type}){
  if(type!=="Text" || name!==id || !/^[a-z0-9.-]+$/.test(name))return name;
  return name.split("-").map(word=>Object.hasOwn(modelWords,word)?modelWords[word]:word.charAt(0).toUpperCase()+word.slice(1)).join(" ");
}

// The category describes the variant. Keep the complete name for search and access checks.
const variant = String.raw`(?:abliterated|un[\s_.–—-]*censored)`;
const variantLabel = new RegExp(
  String.raw`\s*(?:\(${variant}\)|\[${variant}\])|^${variant}[\s_.–—-]+|[\s_.–—-]+${variant}(?=$|[\s_.–—-])`, "gi",
);
function displayName(name){
  return name.replace(variantLabel,"").trim() || name;
}

export function modelLabel(model,preferredName){
  const name=formattedModelName(model);
  const label=displayName(name);
  return label===name&&preferredName?preferredName:label;
}

export function matchesModel(model,{query,provider,type}){
  if(type&&type!==model.type)return false;
  if(!provider&&!query)return true;
  const providers=modelProviders(model);
  if(provider&&!providers.includes(provider))return false;
  if(!query)return true;
  const name=formattedModelName(model);
  return [model.id,model.name,name,displayName(name),model.type,...providers].some(text=>text.toLowerCase().includes(query));
}

export function filterListings(listings,query){
  const term=query.trim().toLowerCase();
  return term?listings.filter(item=>[item.provider,item.route].some(text=>text.toLowerCase().includes(term))):listings;
}

// Availability comes from the current server-side credentials. Never bootstrap
// the browser with a bundled catalog that may belong to a different key.
const initialCatalog={models:[],quotes:{},metrics:{},refreshing:true,stale:true,unverified:true,loading:true};

export function catalogFromResponse(data){
  if(!data?.quotes||!Array.isArray(data.models)||!data.metrics)throw new Error("Invalid catalog");
  const unverified=data.unverified===true;
  return {
    ...data,loading:false,unverified,
    models:unverified?data.models.map(model=>({...model,available:false})):data.models,
    quotes:Object.assign(Object.create(null),data.quotes),
    metrics:Object.assign(Object.create(null),data.metrics),
  };
}

function pollMarket(model,receive,failed){
  let request,timer,stopped=false;
  async function refresh(){
    clearTimeout(timer);
    if(request||document.hidden||stopped)return;
    const current=request={};
    let delay=5000;
    try{
      const data=await call("marketplace",model);
      if(request===current)receive(data);
      if(!data.refreshing&&!data.unverified)delay=30000;
    }catch{
      if(request===current)failed();
    }finally{

      if(request===current){
        request=null;
        if(!stopped&&!document.hidden)timer=setTimeout(refresh,delay);
      }
    }
  }
  function pause(){
    clearTimeout(timer);

    request=null;
  }
  function visibility(){if(document.hidden)pause();else refresh();}
  function restore(event){if(event.persisted)refresh();}
  refresh();
  document.addEventListener("visibilitychange",visibility);
  document.defaultView?.addEventListener("online",refresh);
  document.defaultView?.addEventListener("pageshow",restore);
  return ()=>{
    stopped=true;
    pause();
    document.removeEventListener("visibilitychange",visibility);
    document.defaultView?.removeEventListener("online",refresh);
    document.defaultView?.removeEventListener("pageshow",restore);
  };
}

export function useMarketPrices(){
  const [catalog,setCatalog]=useState(initialCatalog);
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>pollMarket(undefined,
    data=>setCatalog(catalogFromResponse(data)),
    ()=>setCatalog(previous=>catalogFromResponse({...previous,refreshing:false,stale:true,unverified:true})),
  ),[attempt]);
  return useMemo(()=>({...catalog,retry(){
    setCatalog(previous=>({...previous,loading:!previous.models.length,refreshing:true}));
    setAttempt(value=>value+1);
  }}),[catalog]);
}

const noStats={data:null,loading:false,unavailable:false};
export function useModelStats(id,enabled){
  const [state,setState]=useState(noStats);
  useEffect(()=>{
    if(!enabled){setState(noStats);return;}
    setState({...noStats,loading:true});
    return pollMarket(id,
      data=>setState({...noStats,data}),
      ()=>setState({...noStats,unavailable:true}),
    );
  },[id,enabled]);
  return enabled?state:noStats;
}

const percentFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const changeFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0, signDisplay: "exceptZero" });
const usdFormat = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 3 });

export function formatEstimate(value){
  if(value==null)return "—";
  return value>0&&value<.0005?"<$0.001":usdFormat.format(value);
}

export function formatPercent(value,{signed=false}={}){
  if(value==null)return "—";
  return (signed?changeFormat:percentFormat).format(value)+"%";
}

export function formatSavings(percent){
  // Avoid implying parity or a free request when rounding a price comparison.
  if(percent===0)return "0%";
  if(percent<0)return percent>-.5?">-1%":formatPercent(percent);
  if(percent<.5)return "<1%";
  if(percent>=99.5&&percent<100)return ">99%";
  return formatPercent(percent);
}

export function relativePrice(openkey,direct){
  if(!Number.isFinite(openkey)||openkey<0||!Number.isFinite(direct)||direct<=0)return null;
  const difference=(direct-openkey)/direct*100;
  if(!Number.isFinite(difference))return null;
  if(Math.abs(difference)<1e-8)return {label:"Same price",tone:"neutral",percent:0};
  return {label:formatSavings(Math.abs(difference))+(difference>0?" less":" more"),tone:difference>0?"saving":"higher",percent:difference};
}

// Match the example request used on openkey.site.
export function defaultPriceEstimate(model,quote,{includeCosts=false}={}){
  const usage=defaultTokenUsage(model,quote);
  const {openkeyCost,cost}=estimateTokenCost(model,quote,usage);
  const comparable=quote?.unit==="per_1m_tokens" && (!model.unit||model.unit===quote.unit);
  const difference=comparable?relativePrice(openkeyCost,cost):null;
  if(!difference)return {usage,openkeyCost,cost,comparison:null};

  const basis=model.referenceKind==="network"?"reference":"direct";
  const source=basis==="reference"?"network reference":"direct price";
  const input=usage.input.toLocaleString("en-US");
  const output=usage.output.toLocaleString("en-US");
  const tokens=usage.output?input+" input and "+output+" output tokens":input+" input tokens";
  const benchmark=(model.brand||"provider")+" "+source+(model.peak?" (off-peak)":"");
  const description=includeCosts
    ? "For "+tokens+", OpenKey costs "+formatEstimate(openkeyCost)+" compared with "+formatEstimate(cost)+" at the "+benchmark+"."
    : difference.label+" vs. the "+benchmark+" for "+tokens+".";
  return {usage,openkeyCost,cost,comparison:{...difference,basis,description}};
}
