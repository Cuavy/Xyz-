(() => {
  const $ = id => document.getElementById(id);
  const fmt = n => Number.isFinite(n) ? n.toLocaleString("en-US", {style:"currency",currency:"USD",maximumFractionDigits:2}) : "—";
  const pct = n => Number.isFinite(n) ? `${n >= 0 ? "+" : ""}${(n*100).toFixed(2)}%` : "—";
  const granularityNames = {60:"1m",300:"5m",900:"15m"};
  let granularity = 300, candles = [], zones = [], socket = null, reconnectTimer = null, reconnectDelay = 1000;
  let livePrice = null, previousPrice = null, lastMessageAt = 0, currentCandle = null, chart, candleSeries, resizeObserver;
  let alertDistance = 0.35, notificationsEnabled = false, alertedZones = new Map(), lastAlertText = "";
  const overlay = $("zone-overlay"), wrap = $("chart-wrap");

  function setStatus(text, health=text) {
    $("chart-connection").textContent = text;
    $("chart-feed-health").textContent = health;
    $("chart-last-update").textContent = lastMessageAt ? `Updated ${new Date(lastMessageAt).toLocaleTimeString()}` : "No live ticks yet";
  }
  function makeChart() {
    if (!window.LightweightCharts) {
      $("chart-status").textContent = "Chart library could not load. Check your internet connection and reload.";
      return;
    }
    chart = LightweightCharts.createChart($("btc-chart"), {
      width: wrap.clientWidth, height: 470,
      layout: {background:{type:"solid",color:"#0b1421"}, textColor:"#8998ad", fontFamily:"DM Mono, monospace"},
      grid: {vertLines:{color:"#172438"},horzLines:{color:"#172438"}},
      rightPriceScale:{borderColor:"#263449",scaleMargins:{top:0.12,bottom:0.12}},
      timeScale:{borderColor:"#263449",timeVisible:true,secondsVisible:false},
      crosshair:{mode:LightweightCharts.CrosshairMode.Normal},
      handleScroll:true,handleScale:true
    });
    candleSeries = chart.addCandlestickSeries({
      upColor:"#55e0a0",downColor:"#ff6e79",borderUpColor:"#55e0a0",borderDownColor:"#ff6e79",
      wickUpColor:"#55e0a0",wickDownColor:"#ff6e79",priceLineVisible:true,lastValueVisible:true
    });
    chart.timeScale().subscribeVisibleLogicalRangeChange(drawZones);
    chart.timeScale().subscribeSizeChange(drawZones);
    resizeObserver = new ResizeObserver(entries => {
      const r = entries[0].contentRect;
      chart.applyOptions({width:Math.max(320,Math.floor(r.width)),height:Math.max(330,Math.floor(r.height))});
      resizeOverlay(); drawZones();
    });
    resizeObserver.observe(wrap);
    resizeOverlay();
  }
  function resizeOverlay() {
    if (!chart) return;
    const dpr = window.devicePixelRatio || 1;
    overlay.width = Math.floor(wrap.clientWidth*dpr);
    overlay.height = Math.floor(wrap.clientHeight*dpr);
    overlay.style.width = `${wrap.clientWidth}px`;
    overlay.style.height = `${wrap.clientHeight}px`;
    const ctx = overlay.getContext("2d"); ctx.setTransform(dpr,0,0,dpr,0,0);
    drawZones();
  }
  function detectZones(data) {
    if (data.length < 18) return [];
    const found = [];
    const ranges = data.slice(-120).map((c, i, a) => {
      const prev = a[i - 1] || c;
      return Math.max(c.high - c.low, Math.abs(c.high - prev.close), Math.abs(c.low - prev.close));
    });
    const atr = ranges.reduce((sum, value) => sum + value, 0) / Math.max(1, ranges.length);
    for (let i=2;i<data.length-2;i++) {
      const c=data[i], left=data.slice(i-2,i), right=data.slice(i+1,i+3);
      const swingLow = left.every(x=>c.low<=x.low) && right.every(x=>c.low<=x.low);
      const swingHigh = left.every(x=>c.high>=x.high) && right.every(x=>c.high>=x.high);
      if (swingLow) {
        const top=Math.max(Math.min(c.open,c.close), c.low + (c.high-c.low)*0.22);
        found.push({type:"demand",low:c.low,high:Math.max(top,c.low+(c.high-c.low)*0.12),time:c.time,pivots:1});
      }
      if (swingHigh) {
        const bottom=Math.min(Math.max(c.open,c.close), c.high - (c.high-c.low)*0.22);
        found.push({type:"supply",low:Math.min(bottom,c.high-(c.high-c.low)*0.12),high:c.high,time:c.time,pivots:1});
      }
    }
    const merged=[];
    for (const z of found.sort((a,b)=>a.time-b.time)) {
      const match=merged.find(m=>m.type===z.type && z.low<=m.high*1.0015 && z.high>=m.low*0.9985);
      if(match){match.low=Math.min(match.low,z.low);match.high=Math.max(match.high,z.high);match.pivots++;match.time=Math.max(match.time,z.time);}
      else merged.push({...z});
    }
    const now = data[data.length-1].time;
    const scored = merged.map(z => {
      const origin = data.findIndex(c=>c.time===z.time);
      const later = origin >= 0 ? data.slice(origin+1) : [];
      let touches = 0, broken = false, wasInside = false;
      for (const c of later) {
        if (z.type === "demand" && c.close < z.low) broken = true;
        if (z.type === "supply" && c.close > z.high) broken = true;
        const overlaps = c.time > z.time + granularity*2 && c.low <= z.high && c.high >= z.low;
        if (overlaps && !wasInside) touches++;
        wasInside = overlaps;
      }
      const departure = later.slice(0,5);
      const move = departure.length ? (z.type === "demand"
        ? Math.max(...departure.map(c=>c.high))-z.high
        : z.low-Math.min(...departure.map(c=>c.low))) : 0;
      const impulse = atr > 0 ? Math.max(0, move/atr) : 0;
      const ageBars = Math.max(0,(now-z.time)/granularity);
      const recency = Math.max(0, 1-ageBars/Math.max(1,data.length));
      const raw = 1 + Math.min(2,z.pivots-1) + Math.min(1.5,touches*0.5) + Math.min(1.5,impulse*0.45) + recency*0.8 - (broken?5:0);
      const score = Math.max(1,Math.min(5,Math.round(raw)));
      return {...z,touches,impulse,score,grade:score>=5?"A+":score===4?"A":score===3?"B":score===2?"C":"D",broken};
    }).filter(z=>!z.broken);
    return scored.sort((a,b)=>b.time-a.time).slice(0,16);
  }
  function drawZones() {
    if (!chart || !candleSeries) return;
    const ctx=overlay.getContext("2d"),w=wrap.clientWidth,h=wrap.clientHeight,dpr=window.devicePixelRatio||1;
    if(overlay.width!==Math.floor(w*dpr)||overlay.height!==Math.floor(h*dpr)){overlay.width=Math.floor(w*dpr);overlay.height=Math.floor(h*dpr);overlay.style.width=`${w}px`;overlay.style.height=`${h}px`;}
    ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);
    const priceScale=candleSeries.priceToCoordinate, timeScale=chart.timeScale();
    const plotRight=w-68;
    for(const z of zones){
      const yTop=priceScale(z.high),yBottom=priceScale(z.low);
      if(yTop==null||yBottom==null)continue;
      const rawX=timeScale.timeToCoordinate(z.time);
      const x=Math.max(0,rawX==null?0:rawX);
      if(x>=plotRight)continue;
      const color=z.type==="demand"?"85,224,160":"255,110,121";
      ctx.fillStyle=`rgba(${color},0.13)`;ctx.fillRect(x,yTop,plotRight-x,Math.max(2,yBottom-yTop));
      ctx.strokeStyle=`rgba(${color},0.55)`;ctx.lineWidth=1;ctx.setLineDash([5,4]);ctx.strokeRect(x,yTop,plotRight-x,Math.max(2,yBottom-yTop));ctx.setLineDash([]);
      ctx.fillStyle=z.type==="demand"?"#75e5ad":"#ff8790";ctx.font="10px DM Mono, monospace";
      ctx.fillText(`${z.type==="demand"?"DEMAND":"SUPPLY"} · ${z.grade} ${z.score}/5`,Math.max(x+6,6),Math.max(12,yTop+13));
    }
  }
  function renderZoneStats() {
    if(!livePrice||!zones.length){$("nearest-demand").textContent="—";$("nearest-supply").textContent="—";$("demand-distance").textContent="Waiting for zones";$("supply-distance").textContent="Waiting for zones";$("zone-count").textContent="No active zones yet";renderStrongZones();return;}
    const demand=zones.filter(z=>z.type==="demand").sort((a,b)=>Math.abs(livePrice-(a.low+a.high)/2)-Math.abs(livePrice-(b.low+b.high)/2))[0];
    const supply=zones.filter(z=>z.type==="supply").sort((a,b)=>Math.abs(livePrice-(a.low+a.high)/2)-Math.abs(livePrice-(b.low+b.high)/2))[0];
    const distance = z => livePrice < z.low ? (z.low-livePrice)/livePrice*100 : livePrice > z.high ? (livePrice-z.high)/livePrice*100 : 0;
    $("nearest-demand").textContent=demand?`${fmt(demand.low)} – ${fmt(demand.high)} · ${demand.grade}`:"Not detected";
    $("demand-distance").textContent=demand?`${distance(demand).toFixed(2)}% away · strength ${demand.score}/5 · ${demand.touches} retests`:"Need more candles";
    $("nearest-supply").textContent=supply?`${fmt(supply.low)} – ${fmt(supply.high)} · ${supply.grade}`:"Not detected";
    $("supply-distance").textContent=supply?`${distance(supply).toFixed(2)}% away · strength ${supply.score}/5 · ${supply.touches} retests`:"Need more candles";
    $("zone-count").textContent=`${zones.filter(z=>z.type==="demand").length} demand · ${zones.filter(z=>z.type==="supply").length} supply · broken zones excluded`;
    renderStrongZones();checkZoneAlerts();
  }
  function renderStrongZones(){
    const target=$("strong-zones"); if(!target)return;
    const ranked=[...zones].sort((a,b)=>b.score-a.score || b.time-a.time).slice(0,6);
    target.innerHTML=ranked.length?ranked.map(z=>`<div class="zone-rank-row"><span class="zone-rank-type ${z.type}">${z.type.toUpperCase()}</span><span class="zone-rank-price">${fmt(z.low)} – ${fmt(z.high)}</span><span class="zone-grade grade-${z.grade.replace('+','plus')}">${z.grade} · ${z.score}/5</span><small>${z.pivots} pivot · ${z.touches} retest${z.touches===1?'':'s'}</small></div>`).join(''):'<div class="empty">Waiting for enough candle history to rate zones.</div>';
  }
  function checkZoneAlerts(){
    if(!livePrice||!zones.length)return;
    for(const z of zones){
      const gap=livePrice<z.low?(z.low-livePrice)/livePrice*100:livePrice>z.high?(livePrice-z.high)/livePrice*100:0;
      if(gap>alertDistance || z.score<3)continue;
      const key=`${z.type}-${Math.round(z.low)}-${Math.round(z.high)}`;
      const last=alertedZones.get(key)||0;
      if(Date.now()-last<15*60*1000)continue;
      alertedZones.set(key,Date.now());
      const message=`BTC is ${gap===0?'inside':`${gap.toFixed(2)}% from`} ${z.type} zone ${fmt(z.low)}–${fmt(z.high)} (strength ${z.score}/5).`;
      $("zone-alert-message").textContent=message;$("zone-alert-banner").hidden=false;lastAlertText=message;
      if(notificationsEnabled&&"Notification" in window&&Notification.permission==="granted")new Notification("BTC zone approaching",{body:message});
      break;
    }
  }
  function refreshZones(){zones=detectZones(candles);renderZoneStats();drawZones();}
  async function loadCandles(){
    $("chart-loading").style.display="grid";$("chart-status").textContent=`Loading ${granularityNames[granularity]} Coinbase candles…`;
    const end=Math.floor(Date.now()/1000),count=300,start=end-count*granularity;
    const url=`/api/market?type=spotcandles&granularity=${granularity}&start=${start}&end=${end}`;
    const response=await fetch(url,{cache:"no-store"});const body=await response.json();if(!response.ok)throw new Error(body.error||`HTTP ${response.status}`);
    candles=(Array.isArray(body)?body:[]).map(c=>({time:Number(c[0]),low:Number(c[1]),high:Number(c[2]),open:Number(c[3]),close:Number(c[4]),volume:Number(c[5])})).filter(c=>Number.isFinite(c.time)&&c.close>0).sort((a,b)=>a.time-b.time);
    if(!candles.length)throw new Error("Coinbase returned no candles.");
    candleSeries.setData(candles);chart.timeScale().fitContent();currentCandle=candles[candles.length-1];
    refreshZones();$("chart-loading").style.display="none";$("chart-status").textContent=`${candles.length} candles · ${granularityNames[granularity]} timeframe · drag to pan, pinch/scroll to zoom`;
    const change=currentCandle.close/currentCandle.open-1;$("last-candle-change").textContent=pct(change);$("last-candle-change").style.color=change>=0?"var(--green)":"var(--red)";$("last-candle-time").textContent=new Date(currentCandle.time*1000).toLocaleTimeString();
  }
  function updateFromTrade(t){
    const price=Number(t.price),time=Date.parse(t.time)||Date.now();if(!Number.isFinite(price)||price<=0)return;
    previousPrice=livePrice;livePrice=price;lastMessageAt=Date.now();
    $("chart-price").textContent=fmt(price);$("chart-price-change").textContent=previousPrice?`${pct(price/previousPrice-1)} since previous tick`:"Live trade received";
    setStatus("BTC FEED LIVE","LIVE");
    if(!candles.length||!candleSeries)return;
    const bucket=Math.floor(Math.floor(time/1000)/granularity)*granularity;
    if(!currentCandle||bucket>currentCandle.time){
      currentCandle={time:bucket,open:price,high:price,low:price,close:price};candles.push(currentCandle);candles=candles.slice(-350);
    }else if(bucket===currentCandle.time){currentCandle={...currentCandle,high:Math.max(currentCandle.high,price),low:Math.min(currentCandle.low,price),close:price};candles[candles.length-1]=currentCandle;}
    else return;
    candleSeries.update(currentCandle);$("last-candle-change").textContent=pct(currentCandle.close/currentCandle.open-1);$("last-candle-time").textContent=new Date(currentCandle.time*1000).toLocaleTimeString();
    // Re-evaluate zones periodically, not on every tick.
    if(candles.length%4===0)refreshZones();else drawZones();
  }
  function connect(){
    if(reconnectTimer){clearTimeout(reconnectTimer);reconnectTimer=null;}
    try{socket=new WebSocket("wss://advanced-trade-ws.coinbase.com");}catch(e){retry();return;}
    socket.onopen=()=>{reconnectDelay=1000;["market_trades","ticker","heartbeats"].forEach(channel=>socket.send(JSON.stringify({type:"subscribe",product_ids:["BTC-USD"],channel})));setStatus("CONNECTING","CONNECTING");};
    socket.onmessage=e=>{lastMessageAt=Date.now();try{const m=JSON.parse(e.data);if(m.channel==="market_trades")for(const event of m.events||[])for(const trade of event.trades||[])if(trade.product_id==="BTC-USD")updateFromTrade(trade);if(m.channel==="ticker")for(const event of m.events||[])for(const item of event.tickers||[])if(item.product_id==="BTC-USD"){const price=Number(item.price);if(Number.isFinite(price)){$("chart-price").textContent=fmt(price);if(!livePrice)livePrice=price;}}if(m.channel==="heartbeats")setStatus("BTC FEED LIVE","LIVE");}catch(_){}}
    ;socket.onerror=()=>setStatus("FEED ISSUE","ISSUE");socket.onclose=()=>{setStatus("RECONNECTING","RECONNECTING");retry();};
  }
  function retry(){if(reconnectTimer)return;reconnectTimer=setTimeout(()=>{reconnectTimer=null;connect();},reconnectDelay);reconnectDelay=Math.min(reconnectDelay*2,30000);}
  async function setTimeframe(next){if(next===granularity)return;granularity=next;document.querySelectorAll(".timeframe").forEach(b=>b.classList.toggle("active",Number(b.dataset.granularity)===granularity));try{await loadCandles();}catch(e){$("chart-status").textContent=`Could not load candles: ${e.message}`;$("chart-loading").style.display="none";}}
  async function init(){
    makeChart();if(!chart)return;
    document.querySelectorAll(".timeframe").forEach(b=>b.addEventListener("click",()=>setTimeframe(Number(b.dataset.granularity))));
    const distanceSelect=$("alert-distance");if(distanceSelect)distanceSelect.addEventListener("change",()=>{alertDistance=Number(distanceSelect.value)||0.35;});
    const enableButton=$("enable-zone-notifications");if(enableButton)enableButton.addEventListener("click",async()=>{
      if(!("Notification" in window)){enableButton.textContent="Browser notifications unavailable";return;}
      const permission=await Notification.requestPermission();notificationsEnabled=permission==="granted";enableButton.textContent=notificationsEnabled?"Notifications enabled":"Notifications blocked";enableButton.disabled=notificationsEnabled;
    });
    const dismiss=$("dismiss-zone-alert");if(dismiss)dismiss.addEventListener("click",()=>$("zone-alert-banner").hidden=true);
    try{await loadCandles();}catch(e){$("chart-status").textContent=`Could not load candles: ${e.message}`;$("chart-loading").textContent="Could not load chart data. Refresh to try again.";}
    connect();setInterval(()=>{$("chart-clock").textContent=new Date().toLocaleTimeString([],{hour12:false})+" LOCAL";if(lastMessageAt&&Date.now()-lastMessageAt>15000)setStatus("BTC FEED STALE","STALE");},1000);
  }
  init();
})();
