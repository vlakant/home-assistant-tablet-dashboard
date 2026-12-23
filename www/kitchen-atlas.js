/* Public template. Replace example_* entities and placeholder notification services. */
/* Home → Lednice. Only native state and Recorder reads, all times in HA's zone. */
(() => {
  'use strict';
  const DOOR='binary_sensor.example_fridge_door', TEMP='sensor.example_fridge_temperature';
  const BAT='sensor.example_fridge_door_battery', TOTAL='sensor.example_fridge_openings';
  const MIN=60000, HOUR=60*MIN, DAY=24*HOUR, TZ='Europe/Prague';
  const dateFmt=new Intl.DateTimeFormat('sv-SE',{timeZone:TZ,year:'numeric',month:'2-digit',day:'2-digit'});
  const dateKey=t=>dateFmt.format(t);
  const local=(t,opts)=>new Date(t).toLocaleString('cs-CZ',{timeZone:TZ,...opts});
  const dayLabel=t=>local(t,{day:'numeric',month:'numeric'});
  const clock=(t,seconds=false)=>local(t,{hour:'2-digit',minute:'2-digit',...(seconds?{second:'2-digit'}:{})});
  const number=(n,d=0)=>Number(n).toLocaleString('cs-CZ',{maximumFractionDigits:d});
  const degrees=(n,signed=false)=>Number.isFinite(n)?(signed && n>=0.005?'+':'')+number(Math.abs(n)<0.005?0:n,2)+' °C':'—';
  const msLabel=(ms,detail=false)=>{
    if(!Number.isFinite(ms)) return '—';
    if(ms && ms<100) return '< 0,1 s';
    if(ms<59950 && (detail||ms<1000)) return number(ms/1000,1)+' s';
    const sec=Math.round(ms/1000);
    if(sec<60) return sec+' s';
    if(sec<3600) return Math.floor(sec/60)+' min '+sec%60+' s';
    return Math.floor(sec/3600)+' h '+Math.floor(sec/60)%60+' min';
  };
  const numeric=s=>s && s.state!=null && s.state!=='' && Number.isFinite(+s.state)?+s.state:null;
  const keys=t=>[dateKey(t),dateKey(t).slice(0,7),dateKey(t).slice(0,4),'all'];
  const row=(report,k)=>report.rows[k]||[0,0,0,0,0,0,0];
  const mean=a=>a.length?a.reduce((s,n)=>s+n,0)/a.length:null;
  const pad=x=>String(x).padStart(2,'0');
  // Find local period boundaries without assuming a fixed offset, even on DST days.
  function running(report,period,t){
    if(!report.open || report.open>=t) return 0;
    const k=keys(t)[period];
    let left=report.open,right=t;
    if(keys(left)[period]===k) return t-left;
    while(right-left>1){
      const m=Math.floor((left+right)/2);
      if(keys(m)[period]===k) right=m; else left=m;
    }
    return t-right;
  }
  function average(r,period,t){
    const first=keys(r.since)[period], current=keys(t)[period];
    const [y,m]=r.start.split('-').map(Number), [yy,mm]=dateKey(t).split('-').map(Number);
    const dist=[(Date.parse(dateKey(t))-Date.parse(r.start))/DAY,(yy-y)*12+mm-m,yy-y][period];
    // Always exclude the partial installation period and the current one once a full one exists.
    if(dist>=2) return {n:(row(r,'all')[0]-row(r,first)[0]-row(r,current)[0])/(dist-1),full:true,size:dist-1};
    return {n:row(r,'all')[0]/Math.max(1,dist+1),full:false,size:dist+1};
  }
  function normalise(data){
    const points=(id,fn)=>(data[id]||[]).map(v=>({t:Math.round((v.lc||v.lu)*1000),v:fn(v.s)}))
      .filter(x=>Number.isFinite(x.t)).sort((a,b)=>a.t-b.t);
    return {temps:points(TEMP,v=>v==null || v==='' || !Number.isFinite(+v)?null:+v),doors:points(DOOR,v=>v)};
  }
  // Combine closely spaced openings for temperature analysis only.
  // Never reuse a pre-window synthetic Recorder state as an actual temperature reading.
  function analyse(data,from,to,started,queryStart){
    const {temps,doors}=data;
    const measured=temps.filter(p=>p.t>queryStart+10 && p.t<=to);
    const events=[],bad=[],groups=[];
    let open=null, previous=null;
    for(const {t,v} of doors){
      if(t>to) break;
      if(v==='on' && previous==='off' && t>=started) {
        open={a:t,b:null}; events.push(open);
      } else if(v==='off' && open){
        open.b=t;open=null;
      } else if(v!=='on' && v!=='off'){
        open=null;bad.push(t);
      }
      previous=v;
    }
    for(const e of events){
      const g=groups.at(-1);
      if(g && g.b && e.a-g.b<10*MIN && !bad.some(t=>t>=g.b&&t<=e.a)){
        g.b=e.b;g.n++;g.ms+=e.b?e.b-e.a:0;
      } else groups.push({a:e.a,b:e.b,n:1,ms:e.b?e.b-e.a:0});
    }
    const pairs=[];
    for(const [i,g] of groups.entries()){
      if(g.a<from || !g.b || to<g.b+10*MIN) continue;
      const before=measured.filter(p=>p.t<g.a && p.t>=g.a-10*MIN).at(-1);
      if(before?.v==null) continue;
      const next=groups[i+1]?.a??Infinity;
      const after=measured.filter(p=>p.t>=g.b+5*MIN && p.t<=g.b+15*MIN && p.t<next && p.v!=null)
        .sort((a,b)=>Math.abs(a.t-g.b-10*MIN)-Math.abs(b.t-g.b-10*MIN))[0];
      if(!after || bad.some(t=>t>=before.t&&t<=after.t)
        || measured.some(p=>p.t>before.t && p.t<after.t && p.v==null)) continue;
      pairs.push({...g,before,after,delta:after.v-before.v});
    }
    const summary=arr=>({delta:mean(arr.map(g=>g.delta)),n:arr.length});
    return {points:measured.filter(p=>p.t>=from),events:events.filter(e=>e.a>=from),pairs,
      total:summary(pairs),short:summary(pairs.filter(g=>g.ms<15000)),long:summary(pairs.filter(g=>g.ms>=15000))};
  }
  const glyphs={
    fridge:'M6 3.5Q6 2 7.5 2h9Q18 2 18 3.5v16q0 1.5-1.5 1.5h-9Q6 21 6 19.5zM6 10h12M9 5.5V8m0 5v3M8 21v1m8-1v1',
    temp:'M14 13.5V5a3 3 0 0 0-6 0v8.5a5 5 0 1 0 6 0ZM11 9v9m6-12h3m-3 4h2',
    battery:'M3 6h16v12H3zM22 10v4M7 10v4m4-4v4m4-4v4',
    count:'M5 4v16M10 4v16m5-16v16m5-16v16M2 17 22 7',
    time:'M12 3a9 9 0 1 0 .01 0M12 7v5l3 2',
    avg:'M5 19 19 5M12 4a8 8 0 1 0 .01 0',
    max:'M12 6a8 8 0 1 0 .01 0M12 2v4M9 2h6m2.5 5.5L20 5m-8 9 3-4',
    arrow:'m9 6 6 6-6 6'
  };
  const icon=k=>`<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><path d="${glyphs[k]}"/></svg>`;
  const tabs=(values,selected,action)=>`<div class="tabs">${values.map((v,i)=>`<button data-${action}="${i}" aria-pressed="${selected===i}">${v}</button>`).join('')}</div>`;
  function lineChart(a,from,to,hours){
    const valid=a.points.filter(p=>p.v!=null);
    if(!valid.length)return '<p class="empty">Pro tento úsek chybí měření teploty.</p>';
    let lo=Math.floor(Math.min(...valid.map(p=>p.v))*2)/2,hi=Math.ceil(Math.max(...valid.map(p=>p.v))*2)/2;
    if(hi-lo<1){lo-=0.5;hi+=0.5}
    const x=t=>+(1000*(t-from)/(to-from)).toFixed(2),y=v=>+(128-124*(v-lo)/(hi-lo)).toFixed(2);
    let paths='',prev=null;
    for(const p of a.points){
      if(p.v==null){prev=null;continue}
      paths+=(prev && p.t-prev.t<45*MIN?' L':' M')+x(p.t)+' '+y(p.v);
      prev=p;
    }
    const marks=a.events.map(e=>`<line x1="${x(e.a)}" x2="${x(e.a)}" y1="140" y2="155" class="mark"><title>${clock(e.a,true)} · ${e.b?msLabel(e.b-e.a,true):'bez konce'}</title></line>`).join('');
    const ticks=Array.from({length:5},(_,i)=>from+(to-from)*i/4);
    return `<div class="chart">
      <div class="axis">${[hi,(hi+lo)/2,lo].map(v=>`<span>${number(v,2)}°</span>`).join('')}</div>
      <svg class="plot" role="img" aria-label="Vnitřní teplota od ${degrees(Math.min(...valid.map(p=>p.v)))} do ${degrees(Math.max(...valid.map(p=>p.v)))}. Počet otevření ${a.events.length}." viewBox="0 0 1000 160" preserveAspectRatio="none">
      ${[4,66,128].map(v=>`<path class="guide" d="M0 ${v}H1000"/>`).join('')}
      <path d="${paths}" class="curve"/>${valid.length<15?valid.map(p=>`<path class="sample" d="M${x(p.t)} ${y(p.v)}h0.1"/>`).join(''):''}
      ${marks}</svg>
      <div class="xaxis">${ticks.map(t=>`<span>${hours>24?dayLabel(t):clock(t)}</span>`).join('')}</div>
    </div>`;
  }
  function bars(r,period,t){
    const [d,m,y]=keys(t);
    const titles=['Dnes po hodinách','Tento měsíc po dnech','Tento rok po měsících','Otevření podle hodiny'];
    let values,labels;
    if(period===1 || period===2){
      const month=period===1;
      const n=month?new Date(Date.UTC(+y,+m.slice(-2),0)).getUTCDate():12;
      const prefix=month?m:y;
      const list=Array.from({length:n},(_,i)=>prefix+'-'+pad(i+1));
      values=list.map(k=>k>keys(t)[period-1] || k<keys(r.since)[period-1]?null:row(r,k)[0]);
      labels=list.map((_,i)=>month?i+1:['I','II','III','IV','V','VI','VII','VIII','IX','X','XI','XII'][i]);
    } else{
      values=period===3?r.hist:r.day===d?r.hours:Array(24).fill(0);
      labels=values.map((_,i)=>pad(i));
    }
    const high=Math.max(0,...values),step=values.length>15?3:1;
    const peaks=labels.filter((_,i)=>values[i]===high);
    const when=period===1?'den '+peaks[0]:period===2?'měsíc '+peaks[0]:peaks[0]+':00–'+peaks[0]+':59';
    return `<section class="box freq"><h2>${titles[period]}</h2>
      <p class="sub">${high?'Nejvíc otevření · '+when+' · '+high+'×'+(peaks.length>1?' (shodně v dalších '+(peaks.length-1)+')':''):'Bez zaznamenaných otevření'}</p>
      <div class="bars">${values.map((v,i)=>`<div title="${labels[i]} · ${v==null?'mimo období':v+'×'}"><div class="track"><i style="height:${high&&v?100*v/high:0}%" class="${high&&v===high?'peak':''}"></i></div><small>${i%step?'':labels[i]}</small></div>`).join('')}</div>
    </section>`;
  }

  function periods(r,t){
    const labels=['Dnes','Tento měsíc','Letos','Celkem'];
    const averages=[0,1,2].map(i=>average(r,i,t));
    return `<section class="box summary">
      <h2>Počty a průměry</h2>
      <table><thead><tr><th>Období</th><th>Počet</th><th>Otevřeno</th><th>Průměr</th></tr></thead>
      <tbody>${keys(t).map((k,i)=>{
        const stats=row(r,k),avg=averages[i];
        return `<tr><th>${labels[i]}</th><td>${number(stats[0])}×</td><td>${msLabel(stats[1]+running(r,i,t))}</td>
          <td>${avg?`<b>${number(avg.n,1)}×</b>${avg.full?'':'*'} / ${['den','měs.','rok'][i]}`:'—'}</td></tr>`;
      }).join('')}</tbody></table>
      <p class="note">${averages.some(a=>!a.full)?'* Průběžný průměr zahrnuje i neúplná období. Jakmile bude k dispozici celý den, měsíc nebo rok, příslušný průměr použije jen celá období.':'Průměry počítáme z celých ukončených období včetně těch bez otevření.'}</p>
    </section>`;
  }
  function temperature(data,r,t,window,queryStart,expanded){
    const h=[6,24,168][window],from=Math.max(t-h*HOUR,r.since);
    const a=analyse(data,from,t,r.since,queryStart);
    const band=(label,s)=>`<div class="band"><span>${label} <small>· ${s.n}×</small></span><b>${degrees(s.delta,true)}</b></div>`;
    return `<div class="thermal"><div>
      <div class="between"><h2>Teplota a dveře</h2>${tabs(['6 h','24 h','7 dní'],window,'window')}</div>
      <div class="legend"><span>Vnitřní teplota</span><span>Otevření · ${a.events.length}×</span></div>
      ${lineChart(a,from,t,h)}
      </div>
      <div class="change">
        <h2>Změna po zavření</h2>
        <div class="delta">${degrees(a.total.delta,true)}</div>
        <p class="sub">${a.total.n?'Průměr po 10 min · '+a.total.n+' srovnání':'Čekám na měření před a po otevření'}</p>
        ${band('Otevřeno pod 15 s',a.short)}${band('15 s a déle',a.long)}
      </div></div>
      <details class="pairs" ${expanded?'open':''}><summary>Jak se měnila teplota${a.total.n?' · '+a.total.n+' srovnání':''}</summary>
      <p class="note">Otevření s pauzou kratší než 10 minut tvoří pro teplotu jednu skupinu. Porovnáváme poslední údaj nejvýše 10 minut před prvním otevřením s měřením nejblíž 10 minutám po posledním zavření (5 až 15 minut, před dalším otevřením). Doby ve skupině sčítáme. Neúplné dvojice vynecháváme. Teplotu ovlivňuje i cyklus chlazení.</p>
      ${a.pairs.length?`<div class="scroll"><table><thead><tr><th>Začátek</th><th>Otevřeno</th><th>Před</th><th>Po</th><th>Rozdíl</th></tr></thead>
        <tbody>${a.pairs.slice().reverse().map(g=>`<tr>
        <th>${dayLabel(g.a)} <small>${clock(g.a)}</small></th><td>${msLabel(g.ms,true)} <small>${g.n}×</small></td>
        <td>${degrees(g.before.v)} <small>${clock(g.before.t)}</small></td>
        <td>${degrees(g.after.v)} <small>${clock(g.after.t)}</small></td>
        <td><b>${degrees(g.delta,true)}</b></td></tr>`).join('')}</tbody></table></div>`:''}</details>`;
  }
  function recent(r,t,showAll){
    const max=Math.max(1,...r.recent.map(a=>a[1]));
    return `<section class="box recent">
      <div class="between"><h2>Poslední otevření</h2><button class="link" data-info="${DOOR}">Historie ${icon('arrow')}</button></div>
      <div class="entries">${r.recent.slice(0,showAll?12:6).map(([time,len])=>`<div class="entry">
        <span>${dateKey(time)===dateKey(t)?'Dnes':dayLabel(time)}</span><b>${clock(time,true)}</b>
        <div class="meter"><i style="width:${len/max*100}%"></i></div><b>${msLabel(len,true)}</b>
      </div>`).join('') || '<p class="sub">Zatím žádná dokončená otevření.</p>'}</div>
      ${r.recent.length>6?`<button class="more" data-more>${showAll?'Zobrazit méně':'Zobrazit všech '+r.recent.length}</button>`:''}
    </section>`;
  }
  function heading(states,t){
    const door=states[DOOR],temp=numeric(states[TEMP]),battery=numeric(states[BAT]);
    const opened=door?.state==='on',closed=door?.state==='off';
    const since=Date.parse(door?.last_changed),elapsed=Math.max(0,t-since);
    const status=opened?'Otevřeno · '+msLabel(elapsed):closed?'Zavřeno od '+(dateKey(since)===dateKey(t)?'':dayLabel(since)+' ')+clock(since):'Čidlo nedostupné';
    return `<header><button class="title ${opened?'open':closed?'':'offline'}" data-info="${DOOR}">
      <div class="logo">${icon('fridge')}</div><div><h1>Lednice</h1><span class="status">${status}</span></div></button>
      <div class="devices"><button data-info="${TEMP}" aria-label="Vnitřní teplota ${degrees(temp)}">${icon('temp')}${degrees(temp)}</button>
      <button data-info="${BAT}" aria-label="Baterie spínače ${battery??'—'} %">${icon('battery')}${battery===null?'—':battery+' %'}</button></div></header>`;
  }
  function metrics(r,t,p){
    const stats=row(r,keys(t)[p]);
    const [count,total,finished,sum,max,at,long]=stats;
    const yesterday=new Date(Date.parse(dateKey(t))-DAY).toISOString().slice(0,10);
    const previous=row(r,yesterday);
    const compare=p===0 && yesterday>=r.start && !r.open;
    const label=[local(t,{weekday:'long',day:'numeric',month:'long'}),local(t,{month:'long',year:'numeric'}),keys(t)[2],'Od '+local(r.since,{dateStyle:'medium'})][p];
    const card=(glyph,name,value,note)=>`<div class="metric"><label>${icon(glyph)}${name}</label><strong>${value}</strong><small>${note}</small></div>`;
    return `<div class="between select">${tabs(['Dnes','Měsíc','Rok','Celkem'],p,'period')}<span>${label}</span></div>
      <section class="metrics">
        ${card('count','Otevření',number(count)+'×',compare?'Včera '+previous[0]+'×'+(yesterday===r.start?' od '+clock(r.since):''):'Minutu a déle · '+long+'×')}
        ${card('time','Celkem otevřeno',msLabel(total+running(r,p,t)),r.open?'Včetně aktuálního otevření':compare?'Včera '+msLabel(previous[1]):'Součet dob otevření')}
        ${card('avg','Průměrná doba',msLabel(finished?sum/finished:NaN,true),compare?'Minutu a déle · '+long+'×':'Na jedno otevření')}
        ${card('max','Nejdelší doba',msLabel(finished?max:NaN,true),finished?(p?dayLabel(at)+' ':'')+'v '+clock(at):'Bez dokončeného otevření')}
      </section>`;
  }

  const style=`
    :host{display:block;container-type:inline-size;color:var(--primary-text-color,#202b32);font-family:var(--ha-font-family-body,Roboto,system-ui,sans-serif);font-variant-numeric:tabular-nums;line-height:1.4;
      --muted:var(--secondary-text-color,#63737a);--line:color-mix(in srgb,currentColor 12%,transparent);
      --card:var(--ha-card-background,var(--card-background-color,white));--soft:color-mix(in srgb,currentColor 5%,transparent);
      --teal:#0a827e;--orange:#c16a2a;--tint:color-mix(in srgb,var(--teal) 11%,transparent)}
    :host([dark]){--teal:#69d7c7;--orange:#ffb065}
    *{box-sizing:border-box}main{max-width:1180px;padding:26px 26px 38px;margin:auto;font-size:14px}
    button{border:0;background:none;color:inherit;cursor:pointer;font:inherit;padding:0}
    button:hover{filter:brightness(.93)}button:focus-visible,summary:focus-visible{outline:2px solid var(--teal);outline-offset:3px}
    h1,h2,p{margin:0}h1{font-size:30px;font-weight:650;letter-spacing:-.04em;line-height:1.15}
    h2{font-size:17px;font-weight:610;letter-spacing:-.015em}b{font-weight:550}
    .icon{width:18px;height:18px;stroke:currentColor;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round;fill:none;flex:none}
    .between,header,.band{display:flex;justify-content:space-between;align-items:center;gap:10px}
    .title,.devices,.devices button,.metric label,.legend,.link,.status{display:flex;align-items:center;gap:8px}
    .title{text-align:left;gap:14px;--status:var(--teal)}.open{--status:var(--orange)}.offline{--status:var(--muted)}
    .logo{color:var(--status);background:color-mix(in srgb,var(--status) 12%,transparent);width:56px;height:56px;border-radius:17px;display:grid;place-items:center}
    .logo .icon{width:34px;height:34px;stroke-width:1.5}.status{font-size:13px;margin-top:3px;color:var(--muted);gap:6px}
    .status:before,.legend span:before{content:'';display:inline-block;background:var(--status);width:7px;height:7px;border-radius:50%}
    .open .status{color:var(--orange);font-weight:600}.devices button{padding:9px 13px;border:1px solid var(--line);border-radius:24px;font-weight:550;background:var(--card)}
    .devices .icon,.metric label .icon,.link,.more,td b{color:var(--teal)}
    .select{margin:24px 0 12px;color:var(--muted);font-size:13px}.select>span:first-letter{text-transform:uppercase}
    .tabs{display:flex;gap:2px;background:var(--soft);border-radius:11px;padding:3px;color:var(--muted)}
    .tabs button{padding:6px 16px;font-size:13px;font-weight:550;border-radius:8px;white-space:nowrap;min-height:32px}
    .tabs button[aria-pressed=true]{color:var(--primary-text-color,#202b32);background:var(--card);box-shadow:0 1px 4px #00000014}
    .tabs button:hover,.more:hover,.devices button:hover{background:var(--tint)}
    .metrics,.duo,.thermal,.entries{display:grid;gap:14px;grid-template-columns:repeat(4,minmax(0,1fr))}
    .box,.metric{min-width:0;background:var(--card);border-radius:19px;border:1px solid var(--line);padding:21px 23px}
    .metric{padding:18px 20px}.metric label{font-size:13px;color:var(--muted);font-weight:500;gap:7px}
    .metric strong,.delta{display:block;letter-spacing:-.04em;font-size:clamp(23px,2.7cqw,32px);font-weight:600;margin:8px 0 1px;line-height:1.2}
    .metric:first-child{background:linear-gradient(110deg,var(--tint),transparent 135%),var(--card)}
    .metric:first-child strong{color:var(--teal)}small,.sub,.note,.legend,.empty{color:var(--muted);font-size:12px}
    .note{line-height:1.55}.metric small{display:block;margin-top:5px}.box{margin-top:14px}
    .thermal{grid-template-columns:minmax(0,2.35fr) minmax(238px,1fr);align-items:stretch;gap:24px}
    .thermal .tabs button{padding:4px 11px;font-size:12px;min-height:28px}
    .legend{gap:18px;margin:6px 0 14px}.legend span{display:flex;align-items:center;gap:6px}
    .legend span:before{height:3px;width:15px;background:var(--teal);border-radius:3px}
    .legend span+span:before{height:11px;width:3px;background:var(--orange)}
    .chart{display:grid;grid-template-columns:auto 1fr;gap:6px 10px;color:var(--muted);font-size:11px}
    .axis,.xaxis{display:flex;justify-content:space-between}.axis{flex-direction:column;text-align:right;height:136px}
    .xaxis{grid-column:2}.plot{height:160px;width:100%;overflow:visible}
    .plot *{fill:none;stroke:var(--teal);stroke-width:2.3;stroke-linecap:round;stroke-linejoin:round;vector-effect:non-scaling-stroke}
    .plot .sample{stroke-width:5}.plot .guide{stroke:var(--line);stroke-width:1;stroke-dasharray:4 4}.plot .mark{stroke:var(--orange);stroke-width:2.5}
    .change{border-left:1px solid var(--line);padding-left:24px;display:flex;flex-direction:column;justify-content:center}
    .delta{margin:16px 0 4px;font-size:32px}.change .sub{margin-bottom:18px}.band{padding:11px 0;border-top:1px solid var(--line);font-size:13px}
    .pairs{border-top:1px solid var(--line);margin:18px 0 -7px;padding-top:13px}
    summary{color:var(--teal);cursor:pointer;font-size:13px;font-weight:550}details .note{margin:12px 0}
    .duo{grid-template-columns:1.15fr 1fr}.freq{display:flex;flex-direction:column}.freq p{margin:5px 0 14px}
    .scroll{overflow:auto;max-height:300px}table{color:inherit;font-family:inherit;width:100%;border-collapse:collapse;font-size:13px;margin:9px 0 11px}
    td,th{text-align:right;font-weight:450;padding:7px 0;white-space:nowrap}thead th{color:var(--muted);font-size:12px}
    tr th:first-child{text-align:left}tbody tr{border-top:1px solid var(--line)}tbody tr:last-child th{font-weight:600}
    .bars{display:flex;align-items:stretch;gap:1%;flex:1;min-height:142px;padding-top:8px}
    .bars>div{flex:1;display:flex;flex-direction:column;gap:6px;min-width:0;align-items:center}
    .bars small{font-size:10px;height:16px}.track{position:relative;flex:1;width:100%;background:var(--soft);max-width:24px;border-radius:4px}
    .track i,.meter i{position:absolute;background:var(--teal);border-radius:4px;width:100%;bottom:0;left:0}
    .track .peak{background:var(--orange)}.link,.more{font-weight:550;font-size:13px}.link{gap:3px}
    .entries{grid-template-columns:1fr 1fr;gap:0 46px;grid-auto-flow:column;grid-template-rows:repeat(3,auto);margin-top:10px}
    .entries:has(>:nth-child(7)){grid-template-rows:repeat(6,auto)}
    .entry{display:grid;align-items:center;grid-template-columns:50px 68px minmax(24px,1fr) 80px;gap:10px;padding:10px 0;font-size:13px}
    .entry span{color:var(--muted)}.entry b:last-child{text-align:right}.meter{height:6px;position:relative;border-radius:8px;background:var(--soft)}.meter i{height:100%}
    .more{border-radius:10px;background:var(--soft);display:block;width:100%;padding:9px;margin-top:12px}
    footer{margin:15px 3px 0}.empty{padding:30px 0}
    @container(max-width:900px){
      main{padding:20px 16px}.metric{padding:15px}.metrics,.duo{gap:10px}.box{margin-top:10px;padding:18px}
      .duo{grid-template-columns:1fr 1fr}.summary table{font-size:12px}.thermal{gap:16px}.change{padding-left:16px}
      .entries{column-gap:26px}.entry{gap:6px;grid-template-columns:44px 62px minmax(22px,1fr) 74px}
    }
    @container(max-width:740px){
      .metrics{grid-template-columns:1fr 1fr}.duo,.thermal{display:block}.change{border:0;padding:16px 0 0;margin-top:16px;border-top:1px solid var(--line)}
      .change .delta{font-size:26px;margin-top:8px}.change .sub{margin-bottom:10px}.band{padding:8px 0}
      .entries{display:block}.entry{gap:10px}.pairs{margin-top:9px}.bars{height:140px}.scroll table{font-size:12px}
      .scroll small{display:block;font-size:11px}.scroll td,.scroll th{vertical-align:middle}
      .select>span{display:none}.select .tabs{width:100%}.select button{flex:1;padding:6px}
    }
    @container(max-width:520px){
      main{padding:16px 10px 28px}.title{gap:9px}.logo{width:40px;height:44px;border-radius:12px}.logo .icon{width:26px;height:26px}
      .status{font-size:11px}h1{font-size:23px}h2{font-size:15px}.devices{gap:4px}.devices button{font-size:12px;padding:7px;gap:4px}
      .devices .icon,.metric .icon{width:15px;height:15px}.select{margin-top:16px}.metric,.box{padding:14px;border-radius:16px}
      .metric label,.metric small,.note,.sub,.legend,thead th{font-size:11px}.metric strong{font-size:22px}
      .thermal .tabs button{padding:3px 8px;font-size:11px}.legend{margin-top:9px}.chart{font-size:10px}
      .entry{gap:6px}.pairs{padding-bottom:6px}.bars small{font-size:9px}.summary table{font-size:11.5px}
    }
    @container(max-width:365px){
      .devices{display:grid}.devices button{border:0;background:none;padding:1px}.metric,.box{padding:12px 9px}
      .metric strong{font-size:19px}.summary table,thead th{font-size:10px}.thermal .tabs button{padding:3px 6px}
      .between{gap:4px}.thermal h2{font-size:14px}.entry{font-size:12px}
      .scroll table,.scroll small{font-size:10px}
    }
  `;

  class LedniceOverview extends HTMLElement {
    constructor(){
      super();
      this.attachShadow({mode:'open'});
      this.shadowRoot.innerHTML=`<style>${style}</style><main><div id="head"></div><div id="metrics"></div>
        <section class="box" id="temperature"></section><div class="duo" id="tables"></div>
        <div id="recent"></div><footer class="note"></footer></main>`;
      this.period=0;this.window=1;this.showAll=false;
      this.shadowRoot.addEventListener('click',ev=>{
        const el=ev.target.closest('button');
        if(!el)return;
        const d=el.dataset;
        if(d.info) this.dispatchEvent(new CustomEvent('hass-more-info',{detail:{entityId:d.info},bubbles:true,composed:true}));
        if(d.period!==undefined){this.period=+d.period;this.render()}
        if(d.window!==undefined){this.window=+d.window;this.render()}
        if(d.more!==undefined){this.showAll=!this.showAll;this.render()}
        if(d.retry!==undefined)this.refresh();
        if(ev.detail===0 && !d.info){
          const attr=el.getAttributeNames().find(k=>k.startsWith('data-'));
          if(attr) this.shadowRoot.querySelector('['+attr+'="'+el.getAttribute(attr)+'"]')?.focus({preventScroll:true});
        }
      });
    }
    setConfig(config){this.config=config}
    getCardSize(){return 18}
    set hass(hass){
      const old=this._hass;
      this._hass=hass;
      this.toggleAttribute('dark',true);
      if(!this.isConnected)return;
      if(!old||[DOOR,BAT,TEMP,TOTAL].some(id=>old.states[id]!==hass.states[id])){
        this.render();
        if(!this.data&&!this.pending)this.refresh();
        else if([DOOR,TEMP].some(id=>old?.states[id]?.last_changed!==hass.states[id]?.last_changed)){
          clearTimeout(this.delayed);
          this.delayed=setTimeout(()=>this.refresh(),6500);
        }
      }
    }
    connectedCallback(){
      this.render();
      this.refresh();
      this.timer=setInterval(()=>{
        if(document.hidden)return;
        const t=Date.now();
        if(this._hass?.states[DOOR]?.state==='on' || Math.floor(t/MIN)!==this.minute) this.render();
        if(!this.pending && t-(this.lastFetch||0)>2*MIN)this.refresh();
      },1000);
    }
    disconnectedCallback(){clearInterval(this.timer);clearTimeout(this.delayed)}
    get report(){return this._hass?.states[TOTAL]?.attributes?.prehled}
    async refresh(){
      if(!this.isConnected||!this.report||this.pending)return;
      this.pending=true;
      this.lastFetch=Date.now();
      const start=Math.max(this.lastFetch-7*DAY,this.report.since)-30*MIN;
      try{
        const h=await this._hass.callWS({type:'history/history_during_period',entity_ids:[DOOR,TEMP],
          start_time:new Date(start).toISOString(),minimal_response:true,no_attributes:true});
        this.data=normalise(h);
        this.queryStart=start;this.failed=false;
      }catch{this.failed=true}
      finally{this.pending=false;this.render()}
    }
    put(id,html){
      const node=this.shadowRoot.querySelector(id);
      if(node._html!==html){
        node.innerHTML=html;node._html=html;
      }
    }
    render(){
      if(!this._hass||!this.isConnected)return;
      const t=Date.now(),r=this.report;
      const minute=Math.floor(t/MIN);
      this.put('#head',heading(this._hass.states,t));
      if(!r?.rows?.all || ['unavailable','unknown'].includes(this._hass.states[TOTAL].state)){
        this.put('#metrics','<p class="empty">Statistika otevření není dostupná.</p>');
        for(const id of ['#tables','#temperature','#recent','footer'])this.put(id,'');
        this.lastReport=null;return;
      }
      this.put('#metrics',metrics(r,t,this.period));
      this.put('#tables',periods(r,t)+bars(r,this.period,t));
      this.put('#recent',recent(r,t,this.showAll));
      if(this.lastData!==this.data||this.lastWindow!==this.window||this.minute!==minute||this.lastFailed!==this.failed||this.lastReport!==r){
        const opened=this.shadowRoot.querySelector('details')?.open;
        const offset=this.shadowRoot.querySelector('.scroll')?.scrollTop;
        this.put('#temperature',this.failed?'<p>Historii teplot se nepodařilo načíst.</p><button class="more" data-retry>Načíst znovu</button>':
          !this.data?'<p class="sub">Načítám teploty…</p>':temperature(this.data,r,t,this.window,this.queryStart,opened));
        if(offset && this.shadowRoot.querySelector('.scroll'))this.shadowRoot.querySelector('.scroll').scrollTop=offset;
        this.lastData=this.data;this.lastWindow=this.window;this.lastFailed=this.failed;this.lastReport=r;
      }
      this.minute=minute;
      this.put('footer','Sledujeme od '+local(r.since,{dateStyle:'medium',timeStyle:'short'})+'. Časy platí pro Prahu. Délku počítáme jen při známém otevření i zavření.'+
        (r.lost?' Nedokončená měření při výpadku čidla · '+r.lost+'.':''));
    }
  }
  if(!customElements.get('atlas-fridge-overview'))customElements.define('atlas-fridge-overview',LedniceOverview);
})();

/* Kitchen Atlas — a local Home Assistant custom card. No external assets. */
const ATLAS_VERSION='public-1.2.0';
const ATLAS_ICONS={
 lock:'M6 10h12v11H6ZM8 10V6a4 4 0 0 1 8 0v4M12 14v3',
 bed:'M3 19V8m18 11V8M3 15h18M5 15V5h14v10M8 9h3v3H8Zm5 0h3v3h-3Z',
 kitchen:'M5 3v7m3-7v7M5 7h3m-1.5 3v11M15 3c3 0 4 3 4 6s-1 5-4 5V3Zm0 11v7',
 cloud:'M6 18a4 4 0 0 1-1-8 6 6 0 0 1 11-2 5 5 0 0 1 2 10H6Z',
 fog:'M4 8h16M2 12h20M4 16h16M7 20h10',
 rain:'M6 14a4 4 0 0 1-1-8 6 6 0 0 1 11-2 5 5 0 0 1 2 10M7 18l-1 3m6-3-1 3m6-3-1 3',
 storm:'M6 14a4 4 0 0 1-1-8 6 6 0 0 1 11-2 5 5 0 0 1 2 10M12 13l-3 5h4l-2 5',
 partly:'M4 3v2M1 8h2M8 1v2M3 3l2 2M8 5a4 4 0 0 0-4 4m2 11a4 4 0 0 1-1-8 6 6 0 0 1 11-2 5 5 0 0 1 2 10H6Z',
 wind:'M3 7h12a3 3 0 1 0-3-3M2 12h17a3 3 0 1 1-3 3M4 17h6a3 3 0 1 1-3 3',
 weatherUnknown:'M6 18a4 4 0 0 1-1-8 6 6 0 0 1 11-2 5 5 0 0 1 2 10M10 10a2 2 0 0 1 4 0c0 2-2 2-2 4m0 2h.01',
 boy:'M8 6c0-3 8-3 8 0v3a4 4 0 0 1-8 0V6Zm0 1 3-2 2 2 3-1M5 21v-2a7 7 0 0 1 14 0v2',
 girl:'M8 7c0-5 8-5 8 0v2a4 4 0 0 1-8 0V7Zm0 0 4-2 4 2M8 6C5 5 4 8 5 11l3-2m8-3c3-1 4 2 3 5l-3-2M5 21v-2a7 7 0 0 1 14 0v2',
 batteryMini:'M3 6h15v12H3ZM18 10h3v4h-3M6 9v6m3-6v6m3-6v6',
 run:'M16 4a2 2 0 1 1-4 0 2 2 0 0 1 4 0M8 10l4-3 4 4 4 1M12 7l-2 7 5 3-1 5M10 14l-4 5H2',
 timer:'M9 2h6M12 2v4m6.3 2.7 1.4-1.4M20 14a8 8 0 1 1-16 0 8 8 0 0 1 16 0M12 10v4l3 2',
 home:'M3 11 12 3l9 8M5 10v11h14V10M9 21v-7h6v7',sun:'M12 3v2m0 14v2M3 12h2m14 0h2M5.6 5.6 1.4 1.4m10 10 1.4 1.4M5.6 18.4 1.4-1.4m10-10 1.4-1.4M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0',moon:'M20 15A8 8 0 0 1 9 4a8 8 0 1 0 11 11',bulb:'M9 18h6m-6 3h6M8 13a6 6 0 1 1 8 0c-1 1-1 2-1 3H9c0-1 0-2-1-3',drop:'M12 3s-7 8-7 12a7 7 0 0 0 14 0c0-4-7-12-7-12Z',bolt:'m13 2-9 12h7l-1 8 10-13h-7l1-7Z',flame:'M12 3c2 5 6 6 6 11a6 6 0 1 1-12 0c0-3 2-5 3-6 0 4 3 4 3-5Z',thermo:'M10 14V5a2 2 0 0 1 4 0v9a4 4 0 1 1-4 0ZM12 8v9',fridge:'M6 3h12v18H6ZM6 10h12M9 6v2m0 5v3',snow:'M12 2v20M3.3 7l17.4 10M3.3 17 20.7 7M9 4l3 3 3-3M9 20l3-3 3 3M4 10l4-1-1-4M20 14l-4 1 1 4M4 14l4 1-1 4M20 10l-4-1 1-4',person:'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M5 21v-2a7 7 0 0 1 14 0v2',washer:'M4 3h16v18H4ZM4 7h16M7 5h.1m3 0h.1M17 14a5 5 0 1 1-10 0 5 5 0 0 1 10 0M7 14c4-3 6 3 10 0',window:'M4 3h16v18H4ZM12 3v18M4 12h16',wifi:'M3 8a15 15 0 0 1 18 0M6 12a10 10 0 0 1 12 0M9 16a5 5 0 0 1 6 0M12 20h.01',pool:'M3 20c3-3 3 3 6 0s3 3 6 0 3 3 6 0M5 16V5a2 2 0 0 1 4 0m4 11V5a2 2 0 0 1 4 0M5 9h8m-8 5h8',battery:'M5 3h14v18H5ZM9 6h6M9 18h6',bin:'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',leaf:'M20 3C8 3 3 6 3 13a7 7 0 0 0 7 7c7 0 10-5 10-17ZM4 20l10-10',phone:'M7 3H3c-1 10 8 19 18 18v-4l-5-2-2 2a16 16 0 0 1-7-7l2-2-2-5Z',expand:'M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5',close:'m5 5 14 14M5 19 19 5',arrow:'M4 12h16m-6-6 6 6-6 6',check:'m4 12 5 5L20 6'};
const ai=(name)=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ATLAS_ICONS[name]||ATLAS_ICONS.home}"/></svg>`;
const LIGHTS=[['light.example_light_1','Světlo 1','Pracovní plocha'],['light.example_light_2','Světlo 2','Nad stolem'],['light.example_light_3','Světlo 3','Pokoj']];
const CAMERAS=[['camera.example_camera_1','Kamera 1'],['camera.example_camera_2','Vstupní dveře'],['camera.example_camera_3','Kamera 3']];
const TEMPS=[['sensor.example_room_1_temperature','Pokoj 1','boy','sensor.example_room_1_humidity','sensor.example_room_1_battery'],['sensor.example_room_2_temperature','Pokoj 2','girl','sensor.example_room_2_humidity','sensor.example_room_2_battery'],['sensor.example_room_3_temperature','Místnost 3','bed','sensor.example_room_3_humidity','sensor.example_room_3_battery'],['sensor.example_room_4_temperature','Kuchyň','kitchen','sensor.example_room_4_humidity','sensor.example_room_4_battery']];
const STATUS=[['binary_sensor.example_heating_active','Kotel','flame'],['binary_sensor.example_window_open','Okno','window'],['sensor.example_washer_state','Pračka','washer'],['sensor.example_dryer_state','Sušička','washer'],['switch.example_cellar_hall','Sklep','bulb'],['binary_sensor.example_internet_online','Internet','wifi'],['binary_sensor.example_low_tariff','Noční proud','bolt'],['switch.example_pool_filter','Filtrace','pool'],['sensor.example_tablet_battery','Tablet','battery'],['input_boolean.example_bin_ready','Popelnice','bin'],['input_boolean.example_bio_bin_ready','BIO','leaf'],['input_button.example_notification_button','Upozornit','phone'],['lock.example_entrance_lock','Vstupní dveře','lock'],['sensor.example_fridge_temperature','Lednice / mrazák','fridge']];
const DOOR_LOCK='lock.example_entrance_lock';
const DOOR_UNBOLT_CONFIRMED=false;
const ENERGY_METRICS=[['electric','sensor.example_daily_electricity','sensor.example_daily_electricity_cost',2],['gas','sensor.example_daily_gas','sensor.example_daily_gas_cost',2],['water','sensor.example_daily_water','sensor.example_daily_water_cost',0]];
const ENERGY_TOTAL='sensor.example_daily_total_cost';
const CONSUMPTION_DETAILS={
 electric:{name:'Elektřina',unit:'kWh',decimals:2,source:'sensor.example_electricity_total',tariff:true,series:[['VT','vt'],['NT','nt']]},
 gas:{name:'Plyn',unit:'m³',decimals:2,source:'sensor.example_gas_total',series:[['Plyn','single']]},
 water:{name:'Voda',unit:'l',decimals:0,source:'counter.example_water_total',series:[['Voda','single']]}
};
const WEATHER_ENTITY='weather.example_weather';
const HEATING_ENTITY='climate.example_thermostat';
const HEATING_WINDOW_CONTACT='binary_sensor.example_window_open';
const CELLAR_LIGHTS=[['switch.example_cellar_hall','Chodba'],['switch.example_cellar_room_1','Místnost 1'],['switch.example_cellar_room_2','Místnost 2'],['switch.example_cellar_room_3','Místnost 3'],['switch.example_cellar_room_4','Místnost 4']];
const CELLAR_MOTION=['binary_sensor.example_cellar_motion_1','binary_sensor.example_cellar_motion_2'];
const MINUTKA_DEFAULT_RECIPIENT={1:'phone_2',2:'phone_1',3:'none'};
const CALL_REASONS={food:'Jídlo',help:'Pomoc',sex:'Sex',miss:'Chybíš mi',overwhelmed:'Nezvládám',injury:'Zranění',problem:'Problém'};
const CALL_ICONS={
 food:'M5 3v7m3-7v7M5 7h3m-1.5 3v11M15 3c3 0 4 2.8 4 5.8S18 14 15 14V3Zm0 11v7',
 help:'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm-2.6-11.5A2.7 2.7 0 1 1 12 12v2m0 3h.01',
 sex:'M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z',
 miss:'M15 8a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM6 20v-1a6 6 0 0 1 9.4-5m2.9-.8a2.2 2.2 0 0 0-3.1 3.1l3.1 3 3.1-3a2.2 2.2 0 0 0-3.1-3.1Z',
 overwhelmed:'M4 14c1.5-5 4.5-8 8-8 4.4 0 7.3 3.2 8 8M7 14c.8-2.8 2.5-4.5 5-4.5s4.2 1.7 5 4.5M9 18h6m-3-4v4',
 injury:'M9 3h6v6h6v6h-6v6H9v-6H3V9h6V3Z',
 problem:'M12 3 2.8 20h18.4L12 3Zm0 6v5m0 3h.01'
};
const callIcon=name=>`<svg class="call-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${CALL_ICONS[name]}"/></svg>`;
const CSS=`
:host{display:block;color-scheme:dark;background:var(--paper);color:var(--ink);--paper:#17211e;--panel:#202d28;--ink:#eeeadd;--muted:#adb4a9;--line:#37463d;--accent:#efa072;--soft:#584132;--green:#a8c49e;--cold:#293d37;font-family:Arial,Helvetica,sans-serif;font-variant-numeric:tabular-nums;--gap:clamp(8px,1.2vw,16px)}
*{box-sizing:border-box}button,input{font:inherit}button{color:inherit;border:0;cursor:pointer;background:none}button:focus-visible,input:focus-visible{outline:3px solid var(--accent);outline-offset:-3px}button:disabled{cursor:default}svg{width:22px;height:22px;flex:none}button:active:not(:disabled){filter:brightness(.94)}
.atlas{height:100vh;min-height:560px;max-height:1200px;background:var(--paper);padding:clamp(12px,1.8vw,24px);display:grid;grid-template-rows:minmax(82px,1fr) minmax(160px,2.15fr) minmax(162px,1.85fr) minmax(96px,1fr);gap:var(--gap);overflow:visible}
.masthead{display:grid;grid-template-columns:1fr 1fr 1fr;gap:var(--gap);align-items:center;min-height:0}.eyebrow{font-size:11px;font-weight:700;letter-spacing:.17em;text-transform:uppercase;color:var(--muted)}.date{display:flex;flex-direction:column;gap:5px;min-width:0}.weekday{font-size:clamp(16px,1.55vw,20px);color:var(--muted);line-height:1.2}.calendar-date{font-family:Georgia,serif;font-size:clamp(30px,3.4vw,44px);letter-spacing:-.035em;line-height:1.1;white-space:nowrap}.identity{display:flex;align-items:center;gap:16px;min-width:0}.home-mark{width:44px;height:44px;flex:none;color:var(--accent);border:1px solid var(--accent);border-radius:50%;display:grid;place-items:center}.home-mark svg{width:25px;height:25px}.weather-mark{min-width:0;flex:1;align-self:stretch;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;color:var(--green);text-align:center}.weather-mark svg{width:clamp(32px,4vw,52px);height:clamp(32px,4vw,52px);flex:none;stroke-width:1.35}.weather-label{font-size:11px;line-height:1.2;color:var(--muted)}.weather-mark[data-condition="sunny"]{color:var(--accent)}
@media(max-width:760px){.weather-mark{gap:3px}.weather-mark svg{width:24px;height:24px}.weather-label{font-size:9px}}
.timeblock{display:flex;align-items:center;justify-content:center;gap:8px}.clock{font-size:clamp(56px,7.5vw,110px);font-weight:500;letter-spacing:-.075em;line-height:1;color:var(--ink)}.seconds-wrap{display:grid;place-items:center;position:relative;width:44px;height:44px;align-self:end;margin-bottom:9px;color:var(--accent)}.seconds-wrap svg{position:absolute;inset:0;width:100%;height:100%;transform:rotate(-90deg)}.seconds{font-size:18px;font-weight:600}.seconds-ring{stroke-dasharray:113;stroke-dashoffset:113;transition:stroke-dashoffset .3s}.ambients{display:grid;grid-template-columns:1fr 1fr;align-items:center;gap:12px}.ambient{padding-left:16px;border-left:1px solid var(--line);min-width:0;text-align:left}.ambient .value{font-size:clamp(26px,3vw,40px);letter-spacing:-.06em;margin-top:3px;white-space:nowrap}.unit{font-size:.46em;font-weight:400;letter-spacing:0;color:var(--muted);margin-left:3px}.spark{height:22px;width:100%;margin-top:3px;display:block;color:var(--green)}
.cameras{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:var(--gap);min-height:0}.camera{position:relative;background:#1a2420;overflow:hidden;border-radius:14px;min-width:0}.camera-stream{position:absolute;inset:0;display:block;width:100%;height:100%;--ha-card-background:transparent}.camera button{position:absolute;inset:0;display:flex;align-items:flex-end;width:100%;text-align:left;padding:16px;background:linear-gradient(transparent 55%,#07120bd1);color:#fff;gap:10px}.cam-number{font:italic 22px Georgia,serif;opacity:.65}.cam-name{font-size:15px;font-weight:600;letter-spacing:.02em}.camera button svg{margin-left:auto;width:18px}.cam-message{position:absolute;inset:0;display:grid;place-items:center;color:#cad7cd;font-size:13px}.camera-stream{z-index:1}.camera button{z-index:2}
.desk{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:var(--gap);min-height:0}.panel{background:var(--panel);border-radius:14px;padding:clamp(12px,1.3vw,18px);min-height:0;overflow:hidden;position:relative}.panel-head{display:flex;align-items:center;justify-content:space-between;height:20px;gap:8px;margin-bottom:8px}.panel-head h2{font-size:12px;letter-spacing:.09em;text-transform:uppercase;margin:0;font-weight:700}.panel-head>span{color:var(--muted);font-size:11px}.energy{display:grid;grid-template-rows:20px minmax(36px,1fr) minmax(20px,.55fr) 44px;gap:5px}.energy .panel-head{margin:0}.total{display:flex;align-items:center;justify-content:space-between;padding:0;text-align:left}.total-value{font-size:clamp(34px,4.4vw,61px);letter-spacing:-.065em;color:var(--accent);line-height:1}.total-caption{font-size:11px;color:var(--muted);max-width:65px;line-height:1.4;text-align:right}.bars{display:flex;gap:6px;align-items:flex-end;min-height:18px}.bar-col{flex:1;height:100%;display:flex;flex-direction:column;align-items:stretch;justify-content:flex-end;gap:3px}.bar{background:var(--soft);border-radius:3px 3px 0 0;min-height:2px}.bar-col.selected .bar{background:var(--accent)}.bar-col.selected .bar-label{color:var(--accent);font-weight:700}.bar-col{padding:0;text-align:center;cursor:pointer}.bar-col:focus-visible{outline:1px solid var(--accent);outline-offset:2px;border-radius:3px}.energy-today{font-size:10px;color:var(--accent);padding:3px 6px;border:1px solid var(--line);border-radius:5px}.energy-today[hidden]{display:none}.bar-label{font-size:9px;color:var(--muted);text-align:center;line-height:10px}.breakdown{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));border-top:1px solid var(--line);padding-top:7px;gap:6px}.consumption{text-align:left;padding:0}.consumption strong{font-size:clamp(12px,1.16vw,16px);display:block;white-space:nowrap}.consumption small{display:block;font-size:11px;color:var(--muted);margin-top:2px;white-space:nowrap}.consumption .dot{display:inline-block;width:5px;height:5px;border-radius:50%;background:var(--accent);margin-right:4px}
.lights-panel{display:grid;grid-template-rows:20px repeat(3,minmax(0,1fr));gap:4px}.lights-panel .panel-head{margin:0}.light{display:grid;grid-template-columns:34px 1fr 40px;gap:7px;align-items:center;border-bottom:1px solid var(--line);padding:3px 0}.light:last-child{border-bottom:0}.light-toggle{width:34px;height:40px;display:grid;place-items:center;color:var(--muted);border-radius:12px}.light.on .light-toggle{color:var(--accent);background:var(--soft)}.light-label{font-size:14px;font-weight:600}.light-value{font-size:11px;text-align:right;color:var(--muted)}.light input{display:block;width:100%;height:20px;margin:0;appearance:none;background:transparent;cursor:pointer;touch-action:pan-y}.light input::-webkit-slider-runnable-track{height:3px;background:linear-gradient(to right,var(--accent) var(--level,0%),var(--line) var(--level,0%));border-radius:3px}.light input::-webkit-slider-thumb{appearance:none;width:15px;height:15px;border:3px solid var(--panel);border-radius:50%;background:var(--accent);margin-top:-6px;box-shadow:0 0 0 1px var(--accent)}.light input:disabled{opacity:.45;cursor:default}.switch{border:1px solid var(--line);border-radius:20px;width:34px;height:20px;padding:2px;display:block;transition:background .2s}.switch:before{content:'';display:block;height:14px;width:14px;border-radius:50%;background:var(--muted);transition:transform .2s}.light.on .switch{background:var(--accent);border-color:var(--accent)}.light.on .switch:before{background:var(--panel);transform:translateX(12px)}
.climate{display:grid;grid-template-rows:20px 1fr;gap:8px}.climate .panel-head{margin:0}.temps{display:grid;grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr;gap:0;min-height:0}.temp{display:grid;grid-template-columns:1fr auto;align-content:center;text-align:left;padding:5px 10px;gap:4px;border-left:1px solid var(--line)}.temp:nth-child(odd){padding-left:0;border-left:0}.temp:nth-child(-n+2){border-bottom:1px solid var(--line)}.temp-label{font-size:12px;color:var(--muted)}.temp svg{width:17px;height:17px;color:var(--green)}.temp-value{font-size:clamp(25px,2.8vw,38px);line-height:1.05;letter-spacing:-.055em;white-space:nowrap}.humidity{display:inline-flex;align-items:center;gap:3px;font-size:10px;color:var(--muted);align-self:end;text-align:right}.humidity svg{width:12px;height:12px;color:inherit}.temp-details{display:flex;flex-direction:column;align-items:flex-end;justify-content:flex-end;gap:5px;min-width:0}.temp-battery{display:inline-flex;align-items:center;gap:3px;font-size:9px;line-height:1;color:var(--muted);white-space:nowrap}.temp-battery svg{width:13px;height:13px;color:inherit}.temp-battery.low{color:#e6a76a}.temp.cold .temp-value{color:var(--green)}
.status-strip{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));grid-template-rows:1fr 1fr;border-top:1px solid var(--line);min-height:0}.status{display:flex;align-items:center;text-align:left;gap:10px;min-width:0;padding:5px 10px;border-bottom:1px solid var(--line);position:relative}.status:not(:nth-child(7n+1)):before{content:'';position:absolute;height:45%;width:1px;background:var(--line);left:0;top:27%}.status svg{color:var(--muted);width:20px;height:20px}.status-text{min-width:0}.status-label{display:block;font-size:11px;color:var(--muted);margin-bottom:3px}.status-value{display:block;font-size:12px;font-weight:600;line-height:1.15;white-space:normal}.status.active svg{color:var(--accent)}.status.active .status-value{color:var(--accent)}.status.call{color:var(--accent)}.status.call svg{color:var(--accent)}.status.call .status-label{color:var(--accent);font-size:12px;font-weight:600;margin:0}.status.call .status-value{display:none}
.toast{position:fixed;bottom:18px;left:50%;transform:translateX(-50%);padding:13px 20px;border-radius:10px;background:var(--ink);color:var(--paper);z-index:40;font-size:14px;box-shadow:0 4px 20px #0003}.toast[hidden]{display:none}.camera-dialog{border:0;border-radius:18px;padding:0;background:#15211b;color:#fff;max-width:94vw;max-height:94vh;width:1100px;height:80vh}.camera-dialog::backdrop{background:#07110be6}.dialog-header{height:56px;display:flex;align-items:center;justify-content:space-between;padding:0 20px}.dialog-header button{width:44px;height:44px}.dialog-video{height:calc(100% - 56px);position:relative}.dialog-video ha-camera-stream{display:block;width:100%;height:100%}
@media(max-height:680px){.atlas{grid-template-rows:82px minmax(150px,1fr) 190px 96px;gap:8px;padding:12px}.panel{padding:10px 12px}.panel-head h2{font-size:11px}.energy{grid-template-rows:16px minmax(36px,1fr) minmax(27px,.8fr) 44px;gap:5px}.lights-panel{grid-template-rows:16px repeat(3,minmax(0,1fr))}.climate{grid-template-rows:16px 1fr}.status{padding:4px 8px;gap:7px}.status-value{font-size:11px}.identity{gap:10px}.home-mark{width:34px;height:34px}.home-mark svg{width:20px}.eyebrow{font-size:9px}.clock{font-size:64px}.seconds-wrap{width:36px;height:36px}.seconds{font-size:15px}.temp-value{font-size:27px}.total-value{font-size:38px}}
@media(max-width:1050px){.ambients{gap:7px;grid-template-columns:1fr 1fr}.ambient{padding-left:10px}.ambient .value{font-size:29px}.status{gap:6px}.status-label{font-size:10px}.status svg{width:18px;height:18px}.camera button{padding:12px}.cam-name{font-size:13px}.consumption strong{font-size:12px}.consumption small{font-size:10px}.light-label{font-size:12px}.humidity{font-size:9px}}
@media(max-width:760px){.atlas{min-width:760px}.masthead{grid-template-columns:1fr 1fr 1fr}}
.home-mark{position:relative;min-width:44px;min-height:44px;padding:0}.home-mark.minutka-done{background:var(--soft)}.minutka-badge{position:absolute;right:-5px;top:-5px;min-width:18px;height:18px;line-height:18px;border-radius:10px;background:var(--accent);color:var(--paper);font-size:11px;font-weight:bold}.minutka-badge[hidden]{display:none}.minutka-peek{position:absolute;top:calc(100% + 3px);left:50%;transform:translateX(-50%);font-size:10px;line-height:12px;white-space:nowrap;color:var(--accent)}
.minutka-dialog{padding:0;border:1px solid var(--line);border-radius:20px;background:var(--paper);color:var(--ink);width:min(850px,94vw);max-width:94vw;max-height:92vh;overflow:auto;box-shadow:0 24px 100px #0009}.minutka-dialog::backdrop{background:#07110bd9;backdrop-filter:blur(4px)}.minutka-header{display:flex;align-items:center;justify-content:space-between;padding:18px 22px 12px}.minutka-header h2{font:30px Georgia,serif;margin:0}.minutka-header button{display:grid;place-items:center;width:44px;height:44px;border-radius:50%;border:1px solid var(--line)}.minutka-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;padding:0 18px 18px}.minutka-card{background:var(--panel);border:1px solid var(--line);border-radius:15px;padding:16px;min-width:0}.minutka-card-top{display:flex;align-items:center;justify-content:space-between;margin-bottom:18px}.minutka-card-top strong{font-size:15px}.minutka-phase{font-size:11px;color:var(--muted)}.minutka-duration{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px}.minutka-card label{display:block;font-size:11px;color:var(--muted)}.minutka-card input,.minutka-card select{color:var(--ink);background:var(--paper);border:1px solid var(--line);border-radius:8px;width:100%;padding:9px 8px;min-height:44px;margin:5px 0 0;font:14px Arial,sans-serif}.minutka-duration input{font-size:23px;text-align:center;padding:7px 3px;appearance:textfield}.minutka-duration input::-webkit-inner-spin-button{appearance:none}.minutka-presets{display:grid;grid-template-columns:repeat(4,1fr);gap:5px;margin:9px 0 14px}.minutka-presets button{border:1px solid var(--line);border-radius:7px;min-height:34px;font-size:11px;color:var(--muted)}.minutka-field{margin-top:12px}.minutka-buttons{display:flex;gap:7px;margin-top:18px}.minutka-buttons button{min-height:44px;border-radius:9px;border:1px solid var(--line);flex:1;font-size:13px;padding:9px 5px}.minutka-buttons .primary{background:var(--accent);border-color:var(--accent);color:var(--paper);font-weight:bold}.minutka-running{min-height:224px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;text-align:center}.minutka-countdown{font-size:39px;letter-spacing:-.055em;color:var(--accent);line-height:1.1;white-space:nowrap}.minutka-note{font-size:16px;overflow-wrap:anywhere;max-width:100%;line-height:1.35}.minutka-target{font-size:12px;color:var(--muted)}.minutka-footnote{padding:0 22px 18px;color:var(--muted);font-size:11px;line-height:1.5}.minutka-card [hidden]{display:none!important}.minutka-card button:disabled{opacity:.5}
@media(max-height:680px){.minutka-header{padding-top:10px}.minutka-header h2{font-size:26px}.minutka-card{padding:12px}.minutka-card-top{margin-bottom:10px}.minutka-running{min-height:214px}.minutka-buttons{margin-top:12px}}
@media(max-width:760px){.minutka-grid{grid-template-columns:1fr}.minutka-dialog{width:94vw}.minutka-running{min-height:140px}}
.call-dialog{padding:0;border:1px solid var(--line);border-radius:22px;background:var(--paper);color:var(--ink);width:min(760px,92vw);max-width:92vw;box-shadow:0 24px 100px #000a}.call-dialog::backdrop{background:#07110be3;backdrop-filter:blur(5px)}.call-header{display:grid;grid-template-columns:1fr auto;align-items:start;padding:24px 26px 15px}.call-header h2{font:34px Georgia,serif;margin:0 0 6px}.call-header p{margin:0;color:var(--muted);font-size:13px}.call-header button{display:grid;place-items:center;width:44px;height:44px;border-radius:50%;border:1px solid var(--line)}.call-reasons{display:grid;grid-template-columns:repeat(8,minmax(0,1fr));gap:10px;padding:6px 24px 24px}.call-reason{grid-column:span 2;min-height:92px;border:1px solid var(--line);border-radius:14px;background:var(--panel);display:flex;flex-direction:column;align-items:flex-start;justify-content:space-between;text-align:left;padding:13px 16px;transition:transform .15s,border-color .15s,background .15s}.call-reason:nth-child(5){grid-column:2/span 2}.call-reason:hover,.call-reason:focus-visible{border-color:var(--accent);background:var(--soft)}.call-reason:active{transform:scale(.98)}.call-icon{width:27px;height:27px;color:var(--accent)}.call-label{font-size:18px;font-weight:700}.call-reason.urgent{border-color:#8b5b47}.call-reason:disabled{opacity:.55}.call-hint{padding:0 26px 21px;color:var(--muted);font-size:11px;text-align:center}@media(max-height:680px){.call-header{padding-top:16px}.call-header h2{font-size:29px}.call-reason{min-height:76px}.call-reasons{padding-bottom:16px}.call-icon{width:24px;height:24px}}
.consumption-dialog{padding:0;border:1px solid var(--line);border-radius:22px;background:var(--paper);color:var(--ink);width:min(960px,94vw);max-width:94vw;max-height:92vh;overflow:auto;box-shadow:0 24px 100px #000a}.consumption-dialog::backdrop{background:#07110be3;backdrop-filter:blur(5px)}.consumption-body{padding:0 22px 22px}.consumption-loading{min-height:300px;display:grid;place-items:center;color:var(--muted)}.consumption-summary{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px}.consumption-summary span{display:inline-flex;align-items:center;gap:7px;padding:8px 11px;border:1px solid var(--line);border-radius:9px;background:var(--panel);font-size:13px}.consumption-summary i,.consumption-legend i{width:10px;height:10px;border-radius:3px;background:var(--accent)}.consumption-summary i.nt,.consumption-legend i.nt{background:var(--green)}.consumption-summary i.single,.consumption-legend i.single{background:var(--accent)}.consumption-chart-scroll{overflow-x:auto;overscroll-behavior-x:contain;padding-bottom:4px}.consumption-chart{height:300px;min-width:720px;display:grid;grid-template-columns:repeat(24,minmax(20px,1fr));gap:5px;border-bottom:1px solid var(--line);padding-top:10px}.consumption-hour{min-width:0;padding:0;display:grid;grid-template-rows:1fr 20px;gap:3px;border-radius:5px}.consumption-hour.selected{background:#ffffff0b}.consumption-hour:focus-visible{outline:2px solid var(--accent);outline-offset:1px}.consumption-hour-plot{display:flex;align-items:flex-end;justify-content:center;min-height:0}.consumption-hour-stack{display:flex;flex-direction:column-reverse;width:72%;min-height:2px;border-radius:4px 4px 0 0;overflow:hidden;background:var(--line)}.consumption-hour-segment{display:block;min-height:0;background:var(--accent)}.consumption-hour-segment.nt{background:var(--green)}.consumption-hour-segment.single{background:var(--accent)}.consumption-hour-label{font-size:9px;color:var(--muted);text-align:center;line-height:18px}.consumption-hour.selected .consumption-hour-label{color:var(--accent);font-weight:700}.consumption-hour-detail{min-height:42px;margin:12px 0 0;padding:11px 13px;border-radius:10px;background:var(--panel);font-size:14px;line-height:1.35}.consumption-legend{display:flex;flex-wrap:wrap;gap:12px;margin-top:10px;color:var(--muted);font-size:11px}.consumption-legend span{display:inline-flex;align-items:center;gap:6px}.consumption-legend i{display:inline-block}@media(max-height:680px){.consumption-chart{height:235px}.consumption-loading{min-height:235px}.consumption-body{padding-bottom:14px}}

.tablet-power{position:absolute;right:7px;top:4px}.tablet-power[hidden]{display:none}.tablet-power svg{width:14px;height:14px;color:var(--accent)}
.cellar-status{padding-right:6px;gap:6px}.cellar-status .status-text{flex:1}.cellar-motion{position:absolute;right:6px;top:3px;color:var(--muted)}.cellar-motion svg{width:15px;height:15px;color:var(--muted)!important}.cellar-motion.motion-active svg{color:var(--accent)!important}.cellar-status .status-label{padding-right:16px}.cellar-dialog{padding:0;border:1px solid var(--line);border-radius:20px;background:var(--paper);color:var(--ink);width:min(560px,92vw);max-height:92vh;overflow:auto}.cellar-dialog::backdrop{background:#07110bd9;backdrop-filter:blur(4px)}.cellar-lights{display:grid;gap:8px;padding:0 20px}.cellar-lights button{display:flex;align-items:center;gap:12px;min-height:58px;padding:12px;border:1px solid var(--line);border-radius:12px;background:var(--panel);text-align:left}.cellar-lights strong{flex:1;font-size:16px}.cellar-light-state{font-size:12px;color:var(--muted)}.cellar-lights .on{color:var(--accent)}.cellar-lights .on .switch{background:var(--accent)}.cellar-lights .on .switch:before{transform:translateX(12px);background:var(--paper)}.cellar-lights button:disabled{opacity:.5}.cellar-footnote{padding:4px 22px 12px;font-size:11px;color:var(--muted)}
.detail-dialog{padding:0;border:1px solid var(--line);border-radius:20px;background:var(--paper);color:var(--ink);width:min(980px,95vw);max-height:94vh;overflow:auto}.detail-dialog::backdrop{background:#07110bd9;backdrop-filter:blur(4px)}.detail-dialog .minutka-header{position:sticky;top:0;background:var(--paper);z-index:2}.detail-body{padding:0 20px 20px}.door-overview{display:flex;align-items:center;gap:12px;padding:10px 0}.door-current{font-size:28px;flex:1}.door-actions,.detail-period>div,.cooling-tabs{display:flex;gap:8px}.door-actions button,.detail-period button,.cooling-tabs button{min-height:44px;padding:8px 14px;border:1px solid var(--line);border-radius:8px}.door-actions button:disabled{opacity:.4}.door-note,.detail-note{font-size:12px;color:var(--muted);line-height:1.5}.detail-period{display:flex;align-items:center;justify-content:space-between;margin:16px 0}.detail-dialog .selected{background:var(--soft);color:var(--accent);border-color:var(--accent)}.door-events{list-style:none;padding:0;max-height:210px;overflow:auto}.door-events li{display:flex;justify-content:space-between;padding:9px 0;border-bottom:1px solid var(--line);font-size:13px}.door-events time{color:var(--muted)}.cooling-tabs{padding:0 20px 12px}.cooling-content{min-height:200px}.cooling-content atlas-fridge-overview{display:block;color-scheme:dark}.door-chart,.freezer-temperature,.freezer-humidity{--ha-card-background:var(--panel);--primary-text-color:var(--ink);--secondary-text-color:var(--muted);--divider-color:var(--line);--ha-card-border-width:0px;margin-bottom:12px}.status{gap:7px;padding-left:7px;padding-right:7px}.status svg{width:18px;height:18px}.status-value{overflow-wrap:anywhere}.status-label{overflow-wrap:anywhere}@media(min-width:761px) and (max-width:1050px){.status-value{font-size:10px;line-height:1.15}.status-label{font-size:10px}.status.call .status-label{font-size:11px}.status{gap:5px;padding:4px 5px}}@media(max-width:600px){.door-overview{flex-wrap:wrap}.door-actions{width:100%}.door-actions button{flex:1}.door-current{font-size:24px}.detail-body{padding:0 12px 12px}}
.heating-dialog{padding:0;border:1px solid var(--line);border-radius:20px;background:var(--paper);color:var(--ink);width:min(850px,94vw);max-height:92vh;overflow:auto}.heating-dialog::backdrop{background:#07110bd9;backdrop-filter:blur(4px)}.heating-body{padding:0 22px 22px}.heating-controls{display:grid;grid-template-columns:1fr 1.3fr 1fr;gap:16px;align-items:center;background:var(--panel);padding:18px;border-radius:14px}.heating-current{display:block;font-size:36px;color:var(--accent)}.heating-state{display:block;font-size:12px;color:var(--muted);margin-top:8px}.heating-setting label{font-size:12px;color:var(--muted)}.heating-setting>div{display:flex;align-items:center;gap:7px;margin-top:6px}.heating-setting input{width:80px;min-height:44px;text-align:center;background:var(--paper);color:var(--ink);border:1px solid var(--line);border-radius:8px;font-size:24px}.heating-controls button,.heating-history-header button{min-height:44px;border:1px solid var(--line);border-radius:8px;padding:8px 12px}.heating-setting>div button{font-size:23px}.heating-apply{width:100%;margin-top:8px;background:var(--accent);color:var(--paper)}.heating-modes{display:grid;gap:8px}.heating-modes .selected,.heating-history-header .selected{border-color:var(--accent);color:var(--accent);background:var(--soft)}.heating-controls button:disabled{opacity:.5}.heating-history-header{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:18px 0 10px}.heating-history-header>div{display:flex;gap:8px}.heating-history{display:grid;gap:12px;--ha-card-background:var(--panel);--card-background-color:var(--panel);--primary-background-color:var(--paper);--primary-text-color:var(--ink);--secondary-text-color:var(--muted);--divider-color:var(--line);--ha-card-border-color:var(--line);--ha-card-box-shadow:none;color:var(--ink)}.heating-shading-legend{display:flex;align-items:center;gap:8px;margin:0 4px;font-size:12px;color:var(--muted);line-height:1.4}.heating-shading-legend span{width:14px;height:14px;flex:none;background:#b66b2c88;border:1px solid #b66b2c;border-radius:3px}.heating-history-key{display:flex;flex-wrap:wrap;gap:8px 14px}.heating-window-legend[hidden]{display:none}.heating-window-legend span{background:#63d9ed38;border-color:#63d9ed}.heating-window{font-size:12px;color:var(--accent)}@media(max-width:760px){.heating-controls{grid-template-columns:1fr 1fr}.heating-modes{grid-column:span 2;grid-template-columns:1fr 1fr}}@media(max-height:680px){.heating-controls{padding:12px}.heating-current{font-size:30px}.heating-body{padding-bottom:12px}}
/* Phones scroll vertically; the original landscape tablet layout stays unchanged. */
@media(max-width:760px),(max-width:950px) and (max-height:500px){
 :host{--gap:12px;overflow-x:clip}
 .atlas{width:100%;min-width:0;height:auto;min-height:100dvh;max-height:none;grid-template-rows:none;grid-auto-rows:auto;padding:16px 14px calc(20px + env(safe-area-inset-bottom,0px));gap:16px}
 .masthead{grid-template-columns:minmax(0,1fr) auto;gap:16px 10px;align-items:center}
 .identity{gap:10px}.home-mark{width:44px;height:44px}.weekday{font-size:14px}.calendar-date{font-size:28px}.date{gap:3px}
 .timeblock{justify-content:flex-end;gap:6px}.clock{font-size:54px}.seconds-wrap{width:30px;height:30px;margin-bottom:4px}.seconds{font-size:13px}
 .ambients{grid-column:1/-1;grid-template-columns:1fr 1fr;gap:14px}.ambient{padding:8px 12px;background:var(--panel);border:0;border-radius:12px}.ambient .value{font-size:30px}.spark{height:20px;margin-top:4px}.eyebrow{font-size:10px}
 .cameras{grid-template-columns:none;grid-auto-flow:column;grid-auto-columns:88%;grid-template-rows:180px;overflow-x:auto;scroll-snap-type:x mandatory;scroll-padding-inline:0;overscroll-behavior-x:contain;-webkit-overflow-scrolling:touch;gap:10px;padding-bottom:6px}
 .camera{scroll-snap-align:start}.camera button{padding:14px}.cam-name{font-size:15px}
 .desk{grid-template-columns:1fr;gap:12px}.panel{padding:16px}.panel-head h2{font-size:12px}.energy{height:230px;grid-template-rows:20px 60px minmax(42px,1fr) 50px;gap:6px}.total-value{font-size:50px}.consumption strong{font-size:15px}.consumption small{font-size:11px}
 .lights-panel{min-height:250px;grid-template-rows:12px repeat(3,minmax(68px,1fr));gap:6px}.light{grid-template-columns:44px minmax(0,1fr) 44px;gap:10px}.light-toggle{width:44px;height:44px}.light-label{font-size:16px}.light-value{font-size:12px}.light input{height:32px}.light input::-webkit-slider-thumb{width:20px;height:20px;margin-top:-8px}.light button[role=switch]{width:44px;height:28px;padding:6px 5px;position:relative}.light button[role=switch]:after{content:"";position:absolute;inset:-8px 0}.light.on .switch:before{transform:translateX(18px)}
 .climate{min-height:225px;grid-template-rows:12px 1fr}.temp{min-height:88px;padding:12px}.temp-label{font-size:14px}.temp-value{font-size:34px}.humidity{font-size:11px}
 .status-strip{grid-template-columns:repeat(2,minmax(0,1fr));grid-template-rows:none;grid-auto-rows:minmax(66px,auto)}.status{padding:10px;gap:9px}.status-label{font-size:12px}.status-value{font-size:13px;line-height:1.25}.status svg{width:22px;height:22px}.status:before{display:none}.status:nth-child(even){border-left:1px solid var(--line)}.status.call .status-label{font-size:14px}.cellar-motion{right:9px;top:8px}.cellar-motion svg{width:16px;height:16px}
 .minutka-dialog,.cellar-dialog,.heating-dialog,.call-dialog,.consumption-dialog{width:calc(100vw - 24px);max-width:calc(100vw - 24px);max-height:calc(100dvh - 32px);overflow:auto;overscroll-behavior:contain;border-radius:16px}
 .minutka-header,.call-header{padding:14px 16px;background:var(--paper);position:sticky;top:0;z-index:3}.minutka-header h2,.call-header h2{font-size:26px}.minutka-header button,.call-header button{flex:none}.consumption-body{padding:0 14px 16px}.consumption-chart{height:260px}
 .minutka-grid{grid-template-columns:1fr;padding:0 14px 14px}.minutka-card{padding:16px}.minutka-card input,.minutka-card select{font-size:16px}.minutka-duration input{font-size:24px}.minutka-presets button{min-height:44px}.minutka-running{min-height:170px}.minutka-field{margin-top:10px}
 .call-reasons{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;padding:0 14px 14px}.call-reason,.call-reason:nth-child(5){grid-column:auto;min-height:86px;padding:12px}.call-label{font-size:16px}.call-hint{padding:0 16px 16px}
 .cellar-lights{padding:0 14px;gap:8px}.cellar-lights button{gap:8px;padding:12px;min-height:62px}.cellar-lights strong{font-size:15px}.cellar-light-state{font-size:11px}.cellar-footnote{padding:4px 16px 12px}
 .heating-body{padding:0 14px 16px}.heating-controls{grid-template-columns:1fr;gap:16px;padding:16px}.heating-current{font-size:36px}.heating-setting>div{justify-content:flex-start}.heating-setting input{width:100px;font-size:26px}.heating-modes{grid-column:auto;grid-template-columns:1fr 1fr}.heating-history-header{flex-wrap:wrap;gap:10px}.heating-history{min-width:0}.heating-history>*{min-width:0}.heating-history-header>div{flex-wrap:wrap}.heating-shading-legend{font-size:12px}
 .camera-dialog{width:calc(100vw - 20px);height:70dvh;max-height:92dvh;max-width:calc(100vw - 20px)}.dialog-header{padding:0 14px}.toast{max-width:calc(100vw - 24px);width:max-content;font-size:13px;bottom:calc(14px + env(safe-area-inset-bottom,0px))}
}
@media(max-width:950px) and (max-height:500px) and (min-width:761px){
 .masthead{grid-template-columns:1fr 1fr 1fr}.ambients{grid-column:auto}.cameras{grid-template-columns:repeat(3,minmax(0,1fr));grid-auto-flow:row;grid-auto-columns:auto;grid-template-rows:160px;overflow-x:visible;padding-bottom:0}.desk{grid-template-columns:repeat(3,minmax(0,1fr))}.panel{padding:12px}.lights-panel{min-height:230px}.climate{min-height:230px}.temp-value{font-size:28px}.consumption strong{font-size:12px}.consumption small{font-size:10px}.status-strip{grid-template-columns:repeat(3,minmax(0,1fr))}.status:nth-child(even){border-left:0}.status:not(:nth-child(3n+1)){border-left:1px solid var(--line)}.heating-controls{grid-template-columns:1fr 1fr}.heating-modes{grid-column:span 2}.call-reasons{grid-template-columns:repeat(4,minmax(0,1fr))}
}
@media(max-width:360px){.clock{font-size:46px}.calendar-date{font-size:25px}.identity{gap:7px}.seconds-wrap{width:26px;height:26px}.cellar-light-state{max-width:60px}.consumption strong{font-size:13px}}

`;
class KitchenAtlas extends HTMLElement {
 constructor(){super();this.attachShadow({mode:'open'});this._cameraNodes=[];this._historyAt=0;this._historyBusy=false;this._mounted=false;this._generation=0;this._stopDrag=()=>{this._dragging=null;};}
 setConfig(config){this.config=config;if(!this._mounted)this._mount();}
 set hass(hass){this._hass=hass;if(this._mounted){this._update();this._loadHistory();this._prepareCameras();}}
 get hass(){return this._hass;}
 connectedCallback(){window.addEventListener('pointerup',this._stopDrag);window.addEventListener('pointercancel',this._stopDrag);if(!this._mounted)this._mount();if(!this._timer)this._timer=setInterval(()=>{this._clock();if(this._hass){this._updateStatuses();this._drawHeatingWindowBands();}},1000);this._syncServerClock();this._clock();this._prepareCameras();}
 disconnectedCallback(){window.removeEventListener('pointerup',this._stopDrag);window.removeEventListener('pointercancel',this._stopDrag);this._dragging=null;clearInterval(this._timer);this._timer=null;clearTimeout(this._toastTimer);clearTimeout(this._heatingSetTimer);this._generation++;this._cameraLoading=false;}
 getCardSize(){return 12;}
 _s(id){return this._hass?.states[id];}
 _number(id){const v=this._s(id)?.state;return v===undefined||v===null||v===''||['unavailable','unknown'].includes(v)?null:Number.isFinite(Number(v))?Number(v):null;}
 _n(id,d=1){const n=this._number(id);return n===null?'—':n.toLocaleString('cs-CZ',{minimumFractionDigits:d,maximumFractionDigits:d});}
 _text(sel,text){const e=this.shadowRoot.querySelector(sel);if(e&&e.textContent!==String(text))e.textContent=text;}
 _mount(){this._mounted=true;this.shadowRoot.innerHTML=`<style>${CSS}</style><main class="atlas" aria-label="Domácí přehled">
 <header class="masthead"><div class="identity"><button class="home-mark" data-minutka="open" aria-label="Otevřít kuchyňské minutky">${ai('timer')}<span class="minutka-badge" hidden aria-hidden="true"></span><span class="minutka-peek" aria-hidden="true"></span></button><time class="date" id="date"><span class="weekday" id="weekday">Načítání…</span><span class="calendar-date" id="calendar-date"></span></time><button class="weather-mark" data-info="${WEATHER_ENTITY}" aria-label="Počasí: načítání">${ai("weatherUnknown")}</button></div>
 <div class="timeblock" aria-label="Aktuální čas"><time class="clock" id="clock">--:--</time><div class="seconds-wrap"><svg viewBox="0 0 40 40" fill="none"><circle cx="20" cy="20" r="18" stroke="currentColor" opacity=".2" stroke-width="1.5"/><circle class="seconds-ring" cx="20" cy="20" r="18" stroke="currentColor" stroke-width="1.5"/></svg><span class="seconds" id="seconds">--</span></div></div>
 <div class="ambients"><button class="ambient" data-info="sensor.example_outdoor_temperature"><span class="eyebrow">Venku</span><div class="value"><span id="outside">—</span><span class="unit">°C</span></div><svg class="spark" id="outside-spark" viewBox="0 0 120 24" preserveAspectRatio="none"></svg></button><button class="ambient" data-info="sensor.example_indoor_temperature"><span class="eyebrow">Uvnitř</span><div class="value"><span id="inside">—</span><span class="unit">°C</span></div><svg class="spark" id="inside-spark" viewBox="0 0 120 24" preserveAspectRatio="none"></svg></button></div></header>
 <section class="cameras" aria-label="Kamery">${CAMERAS.map(([id,name],i)=>`<div class="camera"><span class="cam-message">Připojuji kameru…</span><div class="camera-stream" data-camera="${id}"></div><button data-expand="${id}" aria-label="Zvětšit kameru ${name}"><span class="cam-number">0${i+1}</span><span class="cam-name">${name}</span>${ai('expand')}</button></div>`).join('')}</section>
 <section class="desk"><section class="panel energy"><div class="panel-head"><h2 id="energy-heading">Dnešní spotřeba</h2><button class="energy-today" data-energy-today="true" hidden>Dnes</button></div><button class="total" data-info="sensor.example_daily_total_cost"><span class="total-value"><span id="cost">—</span><span class="unit">Kč</span></span><span class="total-caption" id="energy-caption">Celkem<br>za dnešek</span></button><div class="bars" aria-label="Denní náklady za posledních sedm dní"><span class="eyebrow" id="history-label">Načítám historii</span></div><div class="breakdown">${[['sensor.example_daily_electricity','bolt','Elektřina','kWh','electric'],['sensor.example_daily_gas','flame','Plyn','m³','gas'],['sensor.example_daily_water','drop','Voda','l','water']].map(([id,icon,name,unit,key])=>`<button class="consumption" data-consumption="${key}" aria-label="${name} – hodinový přehled"><strong><span id="${key}-amount">—</span> ${unit}</strong><small><i class="dot"></i>${name} · <span id="${key}-cost">—</span> Kč</small></button>`).join('')}</div></section>
 <section class="panel lights-panel"><div class="panel-head"></div>${LIGHTS.map(([id,name,desc],i)=>`<div class="light" data-light="${id}"><button class="light-toggle" data-toggle="${id}" aria-label="Přepnout světlo ${name}">${ai('bulb')}</button><div><div class="light-label">${name}</div><input type="range" min="0" max="100" step="1" value="0" data-brightness="${id}" aria-label="Jas ${name}"></div><div><button class="switch" data-toggle="${id}" role="switch" aria-label="Světlo ${name}" aria-checked="false"></button><div class="light-value" id="light-${i}-value">—</div></div></div>`).join('')}</section>
 <section class="panel climate"><div class="panel-head"></div><div class="temps">${TEMPS.map(([id,name,icon,hum],i)=>`<button class="temp" data-info="${id}"><span class="temp-label">${name}</span>${ai(icon)}<span class="temp-value"><span id="temp-${i}">—</span><span class="unit">°C</span></span><span class="temp-details">${hum?`<span class="humidity" title="Relativní vlhkost">${ai("drop")}<span id="humidity-${i}"></span></span>`:""}<span class="temp-battery" id="temp-battery-${i}">${ai("batteryMini")}<span>—</span></span></span></button>`).join('')}</div></section></section>
 <footer class="status-strip" aria-label="Stav domácnosti">${STATUS.map(([id,name,icon],i)=>`<button class="status ${i===11?'call':''}" data-status="${id}" aria-label="${name}">${ai(icon)}${i===8?`<span class="tablet-power" hidden title="Připojeno k napájení">${ai("bolt")}</span>`:""}${i===4?`<span class="cellar-motion" title="Pohyb ve sklepě">${ai('run')}</span>`:''}<span class="status-text"><span class="status-label">${name}</span><span class="status-value" id="status-${i}">—</span></span></button>`).join('')}</footer>
 </main><dialog class="minutka-dialog" aria-labelledby="minutka-title"><div class="minutka-header"><h2 id="minutka-title">Kuchyňské minutky</h2><button data-minutka="close" aria-label="Zavřít minutky">${ai('close')}</button></div><div class="minutka-grid">${[1,2,3].map(n=>`<section class="minutka-card" data-minutka-slot="${n}"><div class="minutka-card-top"><strong>Minutka ${n}</strong><span class="minutka-phase">Připravená</span></div><div class="minutka-setup"><div class="minutka-duration"><label>Hodiny<input data-hours type="number" min="0" max="23" step="1" value="0" inputmode="numeric" aria-label="Hodiny minutky ${n}"></label><label>Minuty<input data-minutes type="number" min="0" max="59" step="1" value="10" inputmode="numeric" aria-label="Minuty minutky ${n}"></label><label>Sekundy<input data-seconds type="number" min="0" max="59" step="1" value="0" inputmode="numeric" aria-label="Sekundy minutky ${n}"></label></div><div class="minutka-presets">${[5,10,15,30].map(m=>`<button data-preset="${m}" aria-label="Nastavit ${m} minut pro minutku ${n}">${m} min</button>`).join('')}</div><label class="minutka-field">Poznámka<input data-note maxlength="120" placeholder="Třeba vyndat pizzu" aria-label="Poznámka minutky ${n}"></label><label class="minutka-field">Upozornit<select data-recipient aria-label="Upozornění minutky ${n}">${[['phone_1','Telefon 1'],['phone_2','Telefon 2'],['none','Jen tablet']].map(([value,label])=>`<option value="${value}"${MINUTKA_DEFAULT_RECIPIENT[n]===value?' selected':''}>${label}</option>`).join('')}</select></label></div><div class="minutka-running" hidden><strong class="minutka-countdown">00:00</strong><div class="minutka-note"></div><div class="minutka-target"></div></div><div class="minutka-buttons"><button class="primary" data-minutka="start" data-slot="${n}">Spustit</button><button class="primary" data-minutka="extend" data-slot="${n}" hidden>+5 minut</button><button data-minutka="cancel" data-slot="${n}" hidden>Zrušit</button></div></section>`).join('')}</div><div class="minutka-footnote">Odpočet běží v Home Assistantu i po zavření tohoto okna. „Jen tablet“ zobrazí dokončení na displeji bez zprávy na mobil.</div></dialog><div class="toast" role="status" hidden></div><dialog class="camera-dialog"><div class="dialog-header"><strong></strong><button aria-label="Zavřít kameru">${ai('close')}</button></div><div class="dialog-video"></div></dialog>`;
 this.shadowRoot.querySelector('.toast').insertAdjacentHTML('beforebegin',`<dialog class="call-dialog" aria-labelledby="call-title"><div class="call-header"><div><h2 id="call-title">Co se děje?</h2><p>Vyber důvod. Oznámení se odešle hned.</p></div><button data-call-dialog="close" aria-label="Zavřít výběr důvodu">${ai('close')}</button></div><div class="call-reasons">${Object.entries(CALL_REASONS).map(([key,label])=>`<button class="call-reason${['overwhelmed','injury','problem'].includes(key)?' urgent':''}" data-call-reason="${key}">${callIcon(key)}<span class="call-label">${label}</span></button>`).join('')}</div><div class="call-hint">Klepnutím na důvod odešleš upozornění.</div></dialog>`);
 this.shadowRoot.addEventListener('click',e=>this._click(e));this.shadowRoot.addEventListener('pointerdown',e=>{if(e.target.matches('[data-brightness]'))this._dragging=e.target;});
 this.shadowRoot.addEventListener('input',e=>{if(e.target.matches('[data-brightness]')){e.target.style.setProperty('--level',e.target.value+'%');const row=e.target.closest('.light');row.querySelector('.light-value').textContent=e.target.value+' %';}});
 this.shadowRoot.addEventListener('change',e=>{if(e.target.matches('[data-brightness]')){const pct=Number(e.target.value);this._service('light',pct?'turn_on':'turn_off',{entity_id:e.target.dataset.brightness,...(pct?{brightness_pct:pct}:{})});}});
 this.shadowRoot.querySelector('.camera-dialog').addEventListener('close',()=>this._closeCamera());
 this._clock();
 }
 _clock(){const d=new Date(),zone=this._hass?.config?.time_zone||'Europe/Prague';const parts=new Intl.DateTimeFormat('cs-CZ',{hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',timeZone:zone}).formatToParts(d);const p=t=>parts.find(x=>x.type===t)?.value||'00';this._text('#clock',p('hour')+':'+p('minute'));this._text('#seconds',p('second'));const weekday=new Intl.DateTimeFormat('cs-CZ',{weekday:'long',timeZone:zone}).format(d);this._text('#weekday',weekday.charAt(0).toLocaleUpperCase('cs-CZ')+weekday.slice(1));this._text('#calendar-date',new Intl.DateTimeFormat('cs-CZ',{day:'numeric',month:'long',timeZone:zone}).format(d));this.shadowRoot.querySelector('.seconds-ring')?.style.setProperty('stroke-dashoffset',String(113*(1-Number(p('second'))/60)));if(!this._serverClockSyncAt||Date.now()-this._serverClockSyncAt>300000)this._syncServerClock();this._updateMinutky();}
 _weatherState(){const condition=this._s(WEATHER_ENTITY)?.state;const states={sunny:["sun","Slunečno"],"clear-night":["moon","Jasná noc"],partlycloudy:["partly","Polojasno"],cloudy:["cloud","Zataženo"],fog:["fog","Mlha"],rainy:["rain","Déšť"],pouring:["rain","Silný déšť"],lightning:["storm","Bouřka"],"lightning-rainy":["storm","Bouřka s deštěm"],snowy:["snow","Sněžení"],"snowy-rainy":["snow","Déšť se sněhem"],hail:["rain","Kroupy"],windy:["wind","Větrno"],"windy-variant":["wind","Větrno a oblačno"],exceptional:["weatherUnknown","Výjimečné počasí"]};const [icon,label]=states[condition]||["weatherUnknown","Počasí není dostupné"];return {condition,icon,label};}
 _updateWeather(){const badge=this.shadowRoot.querySelector(".weather-mark");if(!badge)return;const weather=this._weatherState();badge.innerHTML=ai(weather.icon)+'<span class="weather-label">'+weather.label+'</span>';badge.title=weather.label;badge.setAttribute("aria-label","Počasí: "+weather.label);badge.setAttribute("data-condition",weather.condition||"unknown");}
 _update(){this._updateWeather();this._text('#outside',this._n('sensor.example_outdoor_temperature'));this._text('#inside',this._n('sensor.example_indoor_temperature'));this._updateEnergy();
 LIGHTS.forEach(([id],i)=>{const s=this._s(id),available=s&&!['unavailable','unknown'].includes(s.state),on=s?.state==='on';const row=this.shadowRoot.querySelector(`[data-light="${id}"]`);row.classList.toggle('on',on);const range=row.querySelector('input');const pct=on?Math.round((s.attributes.brightness||0)/255*100):0;range.disabled=!available;row.querySelectorAll('[data-toggle]').forEach(b=>{b.disabled=!available;if(b.getAttribute('role')==='switch')b.setAttribute('aria-checked',String(on));});if(this._dragging!==range){range.value=pct;range.style.setProperty('--level',pct+'%');this._text('#light-'+i+'-value',on?pct+' %':available?'Vypnuto':'Vypínač');}});
 TEMPS.forEach(([id,name,icon,hum],i)=>{this._text('#temp-'+i,this._n(id));if(hum)this._text('#humidity-'+i,this._n(hum,0)+' %');});this._updateTempBatteries();this._updateDetails();this._updateStatuses();this._updateHeating();this._updateMinutky();this._cameraNodes.forEach(({node,id})=>{node.hass=this._hass;node.stateObj=this._s(id);});}
 _updateTempBatteries(){TEMPS.forEach(([id,name,icon,hum,battery],i)=>{const badge=this.shadowRoot.querySelector('#temp-battery-'+i);if(!badge)return;const value=this._number(battery),valid=value!==null&&value>=0&&value<=100,text=valid?Math.round(value)+' %':'—';badge.querySelector('span').textContent=text;badge.classList.toggle('low',valid&&value<=20);badge.title=valid?'Baterie teploměru: '+text:'Stav baterie teploměru není dostupný';badge.setAttribute('aria-label',badge.title);});}
 _boilerState(){return{on:this._s('binary_sensor.example_flame_active')?.state==='on'};}
 _updateStatuses(){const texts=STATUS.map(([id],i)=>{const s=this._s(id),v=s?.state,known=s&&!['unavailable','unknown'].includes(v);switch(i){case 0:return v==='on'?('Topí · '+this._n('sensor.example_heating_level',0)+' %'):v==='off'?'Odpočívá':'—';case 1:return !known?'—':v==='on'?'Otevřeno · '+Math.max(0,Math.floor((Date.now()-new Date(s.last_changed))/60000))+' min':'Zavřeno';case 2:case 3:{if(!known)return'Vypnutá';const map={running:i===2?'Pere':'Suší',sleep:'Pohotovost',power_off:'Vypnutá',end:'Hotovo',pause:'Pozastaveno',spinning:'Odstřeďuje',rinsing:'Máchá',drying:'Suší',cooling:'Chladnutí',cool_down:'Chladnutí',wrinkle_care:'Proti pomačkání',error:'Chyba',initial:'Spouští se',detecting:'Zjišťuje náplň',reserved:'Odložený start',rinse_hold:'Čeká',refreshing:'Osvěžování',steam_softening:'Pára'};const remaining=this._number(i===2?'sensor.example_washer_remaining_minutes':'sensor.example_dryer_remaining_minutes');const active=!['sleep','power_off','end','error'].includes(v);return(map[v]||v)+(active&&remaining>0?' · '+Math.round(remaining)+' min':'');}case 4:return this._cellarState().text;case 5:return v==='on'?'Připojeno':v==='off'?'Odpojeno':'—';case 6:return v==='on'?'Aktivní':v==='off'?'Neaktivní':'—';case 7:return (v==='on'?'Běží':v==='off'?'Vypnuto':'—')+' · '+this._n('sensor.example_pool_temperature')+'°';case 8:return this._n(id,0)+' %';case 9:case 10:return v==='on'?'Připraveno':v==='off'?'Nepřipraveno':'—';case 11:return '';case 12:return this._doorState().text;case 13:return this._n('sensor.example_fridge_temperature')+'° / '+this._n('sensor.example_freezer_temperature')+'°';default:return'—';}});texts.forEach((t,i)=>{this._text('#status-'+i,t);const row=this.shadowRoot.querySelector(`[data-status="${STATUS[i][0]}"]`);row.classList.toggle('active',i===0?this._boilerState().on:i===4?this._cellarState().on:this._s(STATUS[i][0])?.state==='on');if(i===8){const power=this._s('binary_sensor.example_tablet_plugged_in')?.state,plugged=power==='on',label=plugged?'Připojeno k napájení':power==='off'?'Napájení z baterie':'Stav napájení neznámý';const badge=row.querySelector('.tablet-power');if(badge)badge.hidden=!plugged;row.title=label;row.setAttribute('aria-label','Tablet: '+t+', '+label);}if(i===4){row.classList.add('cellar-status');const motion=row.querySelector('.cellar-motion');if(motion){motion.classList.toggle('motion-active',this._cellarState().motion);motion.title=this._cellarState().motion?'Detekován pohyb':'Bez pohybu';}row.setAttribute('aria-label','Sklep: '+t+(this._cellarState().motion?', detekován pohyb':''));}});this._updateCellar();}
 async _service(domain,service,data){if(!this._hass)return;try{await this._hass.callService(domain,service,data);}catch{this._toast('Povel se nepodařilo odeslat. Zkus to znovu.');}}
 _info(entity){this.dispatchEvent(new CustomEvent('hass-more-info',{detail:{entityId:entity},bubbles:true,composed:true}));}
 _click(e){const b=e.target.closest('button');if(!b||b.disabled)return;if(b.dataset.detailClose)return this.shadowRoot.querySelector(b.dataset.detailClose==='door'?'.door-dialog':'.cooling-dialog')?.close();if(b.dataset.doorAction)return this._doorAction(b.dataset.doorAction);if(b.dataset.doorHours)return this._doorHistory(Number(b.dataset.doorHours));if(b.dataset.coolingTab)return this._coolingTab(b.dataset.coolingTab);if(b.dataset.consumptionHour!==undefined)return this._selectConsumptionHour(Number(b.dataset.consumptionHour));if(b.dataset.consumptionClose)return this.shadowRoot.querySelector('.consumption-dialog')?.close();if(b.dataset.consumption)return this._openConsumption(b.dataset.consumption);if(b.dataset.energyDay)return this._selectEnergyDay(b.dataset.energyDay);if(b.dataset.energyToday)return this._selectEnergyDay(this._energyToday());if(b.dataset.heating)return this._heatingAction(b.dataset.heating);if(b.dataset.heatingHours)return this._heatingHistory(Number(b.dataset.heatingHours));if(b.dataset.cellarClose)return this.shadowRoot.querySelector('.cellar-dialog').close();if(b.dataset.cellarToggle&&CELLAR_LIGHTS.some(([id])=>id===b.dataset.cellarToggle))return this._service('switch','toggle',{entity_id:b.dataset.cellarToggle});if(b.dataset.callReason)return this._callDad(b.dataset.callReason);if(b.dataset.callDialog==='close')return this.shadowRoot.querySelector('.call-dialog').close();if(b.dataset.minutka)return this._minutkaAction(b.dataset.minutka,Number(b.dataset.slot));if(b.dataset.preset){const c=b.closest('.minutka-card');c.querySelector('[data-hours]').value=0;c.querySelector('[data-minutes]').value=b.dataset.preset;c.querySelector('[data-seconds]').value=0;return;}if(b.dataset.info)return this._info(b.dataset.info);if(b.dataset.toggle)return this._service('light','toggle',{entity_id:b.dataset.toggle});if(b.dataset.expand)return this._openCamera(b.dataset.expand);if(b.closest('.dialog-header'))return this.shadowRoot.querySelector('.camera-dialog').close();if(b.dataset.status){const id=b.dataset.status;if(id===DOOR_LOCK)return this._openDoor();if(id==='sensor.example_fridge_temperature')return this._openCooling();if(id==='binary_sensor.example_heating_active')return this._openHeating();if(id==='switch.example_cellar_hall')return this._openCellar();if(['switch.example_pool_filter'].includes(id))return this._service('switch','toggle',{entity_id:id});if(id==='input_button.example_notification_button')return this._openCallDialog();this._info(id);}}
 _consumptionBoundary(key){const target=Date.parse(key+'T00:00:00Z'),format=new Intl.DateTimeFormat('en-CA',{timeZone:this._energyZone(),year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});let guess=target;for(let i=0;i<3;i++){const parts=Object.fromEntries(format.formatToParts(new Date(guess)).filter(p=>p.type!=='literal').map(p=>[p.type,p.value])),shown=Date.UTC(Number(parts.year),Number(parts.month)-1,Number(parts.day),Number(parts.hour),Number(parts.minute),Number(parts.second));guess+=target-shown;}return new Date(guess);}
 _consumptionNextKey(key){const date=new Date(key+'T12:00:00Z');date.setUTCDate(date.getUTCDate()+1);return date.toISOString().slice(0,10);}
 _consumptionHour(time){return Number(new Intl.DateTimeFormat('en-GB',{timeZone:this._energyZone(),hour:'2-digit',hourCycle:'h23'}).format(new Date(time)));}
 _hourlyConsumption(history,detail,start,end){const hours=Array.from({length:24},(_,hour)=>({hour,values:Array(detail.series.length).fill(0)})),samples=(history.find(series=>series[0]?.entity_id===detail.source)||[]).map(sample=>({time:Date.parse(sample.last_changed||sample.last_updated),value:String(sample.state).trim()!==''?Number(sample.state):NaN})).filter(sample=>Number.isFinite(sample.time)&&Number.isFinite(sample.value)).sort((a,b)=>a.time-b.time);let previous=null;for(const sample of samples){if(previous===null){previous=sample;continue;}if(sample.time>start&&sample.time<=end){const delta=sample.value-previous.value,hour=this._consumptionHour(sample.time);if(delta>=0){const index=detail.tariff&&(hour>=23||hour<5||hour>=15&&hour<17)?1:0;hours[hour].values[index]+=delta;}}previous=sample;}return {hours,available:samples.length>0};}
 _formatConsumption(value,detail){return value.toLocaleString('cs-CZ',{minimumFractionDigits:detail.decimals,maximumFractionDigits:detail.decimals})+' '+detail.unit;}
 _renderConsumption(detail,data,key){const dialog=this.shadowRoot.querySelector('.consumption-dialog'),body=dialog?.querySelector('.consumption-body');if(!dialog||!body)return;dialog.querySelector('h2').textContent=detail.name+' · '+(key===this._energyToday()?'dnes':this._energyDate(key));if(!data.available){body.innerHTML='<div class="consumption-loading">Pro tento den nejsou hodinová data dostupná.</div>';return;}const totals=detail.series.map((_,i)=>data.hours.reduce((sum,hour)=>sum+hour.values[i],0)),hourTotals=data.hours.map(hour=>hour.values.reduce((a,b)=>a+b,0)),max=Math.max(.000001,...hourTotals),best=Math.max(0,hourTotals.indexOf(Math.max(...hourTotals)));body.innerHTML=`<div class="consumption-summary">${detail.series.map((series,i)=>`<span><i class="${series[1]}"></i>${series[0]} <strong>${this._formatConsumption(totals[i],detail)}</strong></span>`).join('')}</div><div class="consumption-chart-scroll"><div class="consumption-chart" role="group" aria-label="Spotřeba po hodinách">${data.hours.map((hour,i)=>{const total=hourTotals[i],height=total?Math.max(3,total/max*100):0,label=detail.series.map((series,j)=>series[0]+' '+this._formatConsumption(hour.values[j],detail)).join(', ');return `<button class="consumption-hour" data-consumption-hour="${i}" title="${String(i).padStart(2,'0')}:00–${String((i+1)%24).padStart(2,'0')}:00 · ${label}" aria-label="${String(i).padStart(2,'0')}:00 až ${String((i+1)%24).padStart(2,'0')}:00, ${label}"><span class="consumption-hour-plot"><span class="consumption-hour-stack" style="height:${height}%">${hour.values.map((value,j)=>value>0?`<i class="consumption-hour-segment ${detail.series[j][1]}" style="height:${total?value/total*100:0}%" aria-hidden="true"></i>`:'').join('')}</span></span><span class="consumption-hour-label">${i%3===0?String(i).padStart(2,'0'):''}</span></button>`;}).join('')}</div></div><div class="consumption-hour-detail" aria-live="polite"></div><div class="consumption-legend">${detail.series.map(series=>`<span><i class="${series[1]}"></i>${series[0]}</span>`).join('')}${detail.tariff?'<span>NT: 23–5 a 15–17 hodin</span>':''}<span>Klepnutím na sloupec zobrazíš přesnou hodnotu.</span></div>`;this._consumptionDetail=detail;this._consumptionData=data;this._selectConsumptionHour(best);}
 _selectConsumptionHour(hour){if(!Number.isInteger(hour)||hour<0||hour>23||!this._consumptionData||!this._consumptionDetail)return;const dialog=this.shadowRoot.querySelector('.consumption-dialog'),row=this._consumptionData.hours[hour];dialog?.querySelectorAll('[data-consumption-hour]').forEach(button=>button.classList.toggle('selected',Number(button.dataset.consumptionHour)===hour));const detail=dialog?.querySelector('.consumption-hour-detail');if(detail)detail.textContent=String(hour).padStart(2,'0')+':00–'+String((hour+1)%24).padStart(2,'0')+':00 · '+this._consumptionDetail.series.map((series,i)=>series[0]+' '+this._formatConsumption(row.values[i],this._consumptionDetail)).join(' · ');}
 async _openConsumption(type){const detail=CONSUMPTION_DETAILS[type];if(!detail||!this._hass)return;let dialog=this.shadowRoot.querySelector('.consumption-dialog');if(!dialog){dialog=document.createElement('dialog');dialog.className='consumption-dialog';dialog.setAttribute('aria-labelledby','consumption-title');dialog.innerHTML=`<div class="minutka-header"><h2 id="consumption-title">Hodinová spotřeba</h2><button data-consumption-close="yes" aria-label="Zavřít hodinovou spotřebu">${ai('close')}</button></div><div class="consumption-body"><div class="consumption-loading">Načítám hodinový přehled…</div></div>`;this.shadowRoot.append(dialog);}const key=this._energySelected||this._energyToday(),start=this._consumptionBoundary(key),next=this._consumptionBoundary(this._consumptionNextKey(key)),end=key===this._energyToday()?new Date(Math.min(Date.now(),next.getTime())):next,token=(this._consumptionToken||0)+1;this._consumptionToken=token;dialog.querySelector('h2').textContent=detail.name+' · '+(key===this._energyToday()?'dnes':this._energyDate(key));dialog.querySelector('.consumption-body').innerHTML='<div class="consumption-loading">Načítám hodinový přehled…</div>';if(!dialog.open)dialog.showModal();try{const history=await this._hass.callApi('GET',`history/period/${start.toISOString()}?filter_entity_id=${detail.source}&end_time=${end.toISOString()}&minimal_response&no_attributes`);if(token!==this._consumptionToken)return;this._renderConsumption(detail,this._hourlyConsumption(history,detail,start.getTime(),end.getTime()),key);}catch{if(token===this._consumptionToken)dialog.querySelector('.consumption-body').innerHTML='<div class="consumption-loading">Hodinový přehled se nepodařilo načíst.</div>';}}
 _doorState(){const s=this._s(DOOR_LOCK),state=s?.state,labels={locked:'Zamčeno',unlocked:'Odemčeno',locking:'Zamykání…',unlocking:'Odemykání…',open:'Střelka zatažena',opening:'Otevírání…',jammed:'Zámek zablokován'};return {state,text:labels[state]||'Stav neznámý',safe:DOOR_UNBOLT_CONFIRMED&&!!(Number(s?.attributes?.supported_features)&1)&&!s?.attributes?.code_format};}
 _updateDoor(){const d=this.shadowRoot.querySelector('.door-dialog');if(!d?.open)return;const s=this._doorState();d.querySelector('.door-current').textContent=s.text;d.querySelectorAll('[data-door-action]').forEach(b=>b.disabled=!!this._doorBusy||!s.safe||!['locked','unlocked'].includes(s.state)||b.dataset.doorAction===(s.state==='locked'?'lock':'unlock'));d.querySelector('.door-note').textContent=s.safe?'Odemknutí ponechá střelku vysunutou.':'Samostatné odemknutí bez zatažení střelky není potvrzené. Ovládání není dostupné.';}
 async _doorAction(action){const s=this._doorState();if(!['lock','unlock'].includes(action)||!s.safe||this._doorBusy||!['locked','unlocked'].includes(s.state)||action===(s.state==='locked'?'lock':'unlock'))return;this._doorBusy=true;this._updateDoor();try{await this._hass.callService('lock',action,{entity_id:DOOR_LOCK});}catch{this._toast('Povel zámku se nepodařilo odeslat.');}finally{this._doorBusy=false;this._updateDoor();}}
 async _detailHistory(container,config){const helpers=await window.loadCardHelpers();if(!container.isConnected)return;const card=helpers.createCardElement(config);card.hass=this._hass;container.replaceChildren(card);}
 _updateDetails(){this._updateDoor();for(const d of this.shadowRoot.querySelectorAll('.detail-dialog[open]')){const fridge=d.querySelector('atlas-fridge-overview');if(fridge)fridge.hass=this._hass;for(const graph of d.querySelectorAll('hui-history-graph-card'))graph.hass=this._hass;}}
 _openDoor(){let d=this.shadowRoot.querySelector('.door-dialog');if(!d){d=document.createElement('dialog');d.className='detail-dialog door-dialog';d.setAttribute('aria-labelledby','door-title');d.innerHTML=`<div class="minutka-header"><h2 id="door-title">Vstupní dveře</h2><button data-detail-close="door" aria-label="Zavřít dveře">${ai('close')}</button></div><div class="detail-body"><div class="door-overview">${ai('lock')}<strong class="door-current"></strong><div class="door-actions"><button data-door-action="unlock">Odemknout</button><button data-door-action="lock">Zamknout</button></div></div><p class="door-note"></p><div class="detail-period"><strong>Historie zámku</strong><div><button data-door-hours="24">24 hodin</button><button data-door-hours="168">7 dní</button></div></div><div class="door-chart"></div><ol class="door-events" aria-label="Poslední změny zámku"></ol><p class="detail-note">Historie obsahuje změny stavu zaznamenané v Home Assistantu.</p></div>`;d.addEventListener('close',()=>{d.querySelector('.door-chart').replaceChildren();this._doorHistoryRequest=(this._doorHistoryRequest||0)+1;});this.shadowRoot.append(d);}if(!d.open)d.showModal();this._updateDoor();this._doorHistory(this._doorHours||24);}
 async _doorHistory(hours){if(![24,168].includes(hours))return;this._doorHours=hours;const d=this.shadowRoot.querySelector('.door-dialog');if(!d)return;const request=this._doorHistoryRequest=(this._doorHistoryRequest||0)+1;d.querySelectorAll('[data-door-hours]').forEach(b=>b.classList.toggle('selected',Number(b.dataset.doorHours)===hours));const events=d.querySelector('.door-events');events.textContent='Načítám historii…';this._detailHistory(d.querySelector('.door-chart'),{type:'history-graph',entities:[{entity:DOOR_LOCK,name:'Zámek'}],hours_to_show:hours}).catch(()=>{});const end=new Date(),start=new Date(end-hours*3600000);try{const history=await this._hass.callApi('GET',`history/period/${start.toISOString()}?filter_entity_id=${DOOR_LOCK}&end_time=${end.toISOString()}&minimal_response&no_attributes`);if(request!==this._doorHistoryRequest)return;const rows=history.flat().filter(s=>Date.parse(s.last_changed||s.last_updated)>start.getTime()+1000&&['locked','unlocked','open'].includes(s.state)).slice(-40).reverse();events.replaceChildren();if(!rows.length)events.textContent='V tomto období nejsou zaznamenané změny.';for(const s of rows){const row=document.createElement('li'),date=document.createElement('time'),state=document.createElement('strong');date.textContent=new Intl.DateTimeFormat('cs-CZ',{day:'numeric',month:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',timeZone:this._energyZone()}).format(new Date(s.last_changed||s.last_updated));state.textContent={locked:'Zamčeno',unlocked:'Odemčeno',open:'Střelka zatažena'}[s.state];row.append(date,state);events.append(row);}}catch{if(request===this._doorHistoryRequest)events.textContent='Historii zámku se nepodařilo načíst.';}}
 _openCooling(){let d=this.shadowRoot.querySelector('.cooling-dialog');if(!d){d=document.createElement('dialog');d.className='detail-dialog cooling-dialog';d.setAttribute('aria-labelledby','cooling-title');d.innerHTML=`<div class="minutka-header"><h2 id="cooling-title">Lednice a mrazák</h2><button data-detail-close="cooling" aria-label="Zavřít chlazení">${ai('close')}</button></div><div class="cooling-tabs"><button data-cooling-tab="fridge">Lednice</button><button data-cooling-tab="freezer">Mrazák</button></div><div class="cooling-content"></div>`;d.addEventListener('close',()=>d.querySelector('.cooling-content').replaceChildren());this.shadowRoot.append(d);}if(!d.open)d.showModal();this._coolingTab('fridge');}
 _coolingTab(tab){if(!['fridge','freezer'].includes(tab))return;const d=this.shadowRoot.querySelector('.cooling-dialog');d.querySelectorAll('[data-cooling-tab]').forEach(b=>b.classList.toggle('selected',b.dataset.coolingTab===tab));const content=d.querySelector('.cooling-content');content.replaceChildren();if(tab==='fridge'&&this._s('sensor.example_fridge_openings')?.attributes?.prehled){const overview=document.createElement('atlas-fridge-overview');overview.setConfig({});overview.hass=this._hass;content.append(overview);overview.hass=this._hass;return;}const body=document.createElement('div');body.className='detail-body';body.innerHTML='<div class="freezer-temperature"></div><div class="freezer-humidity"></div>';content.append(body);this._detailHistory(body.querySelector('.freezer-temperature'),{type:'history-graph',title:tab==='fridge'?'Teplota lednice · 24 hodin':'Teplota mrazáku · 24 hodin',entities:[{entity:tab==='fridge'?'sensor.example_fridge_temperature':'sensor.example_freezer_temperature',name:tab==='fridge'?'Lednice':'Mrazák'}],hours_to_show:24}).catch(()=>this._toast('Historii se nepodařilo načíst.'));this._detailHistory(body.querySelector('.freezer-humidity'),{type:'history-graph',title:tab==='fridge'?'Dveře lednice · 24 hodin':'Vlhkost mrazáku · 24 hodin',entities:[{entity:tab==='fridge'?'binary_sensor.example_fridge_door':'sensor.example_freezer_humidity',name:tab==='fridge'?'Dveře':'Vlhkost'}],hours_to_show:24}).catch(()=>{});}

 _openHeating(){let d=this.shadowRoot.querySelector('.heating-dialog');if(!d){d=document.createElement('dialog');d.className='heating-dialog';d.setAttribute('aria-labelledby','heating-title');d.innerHTML=`<div class="minutka-header"><h2 id="heating-title">Kotel a termostat</h2><button data-heating="close" aria-label="Zavřít kotel">${ai('close')}</button></div><div class="heating-body"><section class="heating-controls"><div><span class="status-label">Teplota v místnosti</span><strong class="heating-current">—</strong><span class="heating-state"></span></div><div class="heating-setting"><label for="heating-target">Požadovaná teplota</label><div><button data-heating="minus" aria-label="Snížit teplotu">−</button><input id="heating-target" type="number" inputmode="decimal" aria-label="Požadovaná teplota"><span>°C</span><button data-heating="plus" aria-label="Zvýšit teplotu">+</button></div></div><div class="heating-modes"><button data-heating="heat">Zapnout topení</button><button data-heating="off">Vypnout topení</button></div></section><p class="heating-window" hidden>Otevřené okno v ložnici: topení řídí také automatická pauza.</p><div class="heating-history-header"><strong>Historie topení</strong><div><button data-heating-hours="24">24 hodin</button><button data-heating-hours="168">7 dní</button></div></div><div class="heating-history" aria-live="polite"></div></div>`;this.shadowRoot.append(d);d.querySelector('input').addEventListener('input',()=>{this._heatingDirty=true;this._scheduleHeatingUpdate();});d.querySelector('input').addEventListener('change',()=>{clearTimeout(this._heatingSetTimer);this._heatingAction('apply');});d.addEventListener('close',()=>{if(this._heatingDirty){clearTimeout(this._heatingSetTimer);this._heatingAction('apply');}});}this._heatingDirty=false;this._updateHeating();if(!d.open)d.showModal();this._heatingHistory(this._heatingHours||24);}
 _updateHeating(){const d=this.shadowRoot.querySelector('.heating-dialog');if(!d)return;const s=this._s(HEATING_ENTITY),a=s?.attributes||{},known=s&&['heat','off','cool'].includes(s.state),input=d.querySelector('input');input.min=a.min_temp??19;input.max=a.max_temp??24;input.step=a.target_temp_step||.1;if(!this._heatingDirty&&this.shadowRoot.activeElement!==input)input.value=Number.isFinite(a.temperature)?a.temperature:'';input.disabled=!known;d.querySelectorAll('[data-heating]').forEach(b=>{if(b.dataset.heating!=='close'){b.disabled=!known;b.classList.toggle('selected',b.dataset.heating===s?.state);}});this._text('.heating-current',Number.isFinite(a.current_temperature)?a.current_temperature.toLocaleString('cs-CZ',{maximumFractionDigits:1})+' °C':'—');this._text('.heating-state',!known?'Termostat nedostupný':s.state==='off'?'Topení vypnuto':this._s('binary_sensor.example_flame_active')?.state==='on'?'Hořák běží':'Termostat zapnutý · hořák v klidu');d.querySelector('.heating-window').hidden=this._s('binary_sensor.example_window_open')?.state!=='on';this._heatingCards?.forEach(c=>{c.hass=this._hass;});}
 _scheduleHeatingUpdate(){clearTimeout(this._heatingSetTimer);const input=this.shadowRoot.querySelector('#heating-target'),a=this._s(HEATING_ENTITY)?.attributes||{},v=Number(input?.value);if(!input?.value||!Number.isFinite(v)||v<(a.min_temp??19)||v>(a.max_temp??24))return;this._heatingSetTimer=setTimeout(()=>this._heatingAction('apply'),600);}
 async _heatingAction(action){if(action==='close')return this.shadowRoot.querySelector('.heating-dialog')?.close();const s=this._s(HEATING_ENTITY);if(!s||!['heat','off','cool'].includes(s.state))return;const input=this.shadowRoot.querySelector('#heating-target'),a=s.attributes||{},min=a.min_temp??19,max=a.max_temp??24,step=a.target_temp_step||.1;if(['plus','minus'].includes(action)){const v=Number(input.value);if(!input.value||!Number.isFinite(v))return;input.value=Math.min(max,Math.max(min,Math.round((v+(action==='plus'?step:-step))*10)/10));this._heatingDirty=true;this._scheduleHeatingUpdate();return;}if(action==='apply'){clearTimeout(this._heatingSetTimer);const temperature=Number(input.value);if(!input.value||!Number.isFinite(temperature)||temperature<min||temperature>max)return this._toast('Zadej teplotu mezi '+min+' a '+max+' °C.');try{await this._hass.callService('climate','set_temperature',{entity_id:HEATING_ENTITY,temperature});this._heatingDirty=false;}catch{this._toast('Teplotu se nepodařilo nastavit.');}return;}if(['heat','off'].includes(action))return this._service('climate','set_hvac_mode',{entity_id:HEATING_ENTITY,hvac_mode:action});}
 _drawHeatingWindowBands(){
  const dialog=this.shadowRoot.querySelector('.heating-dialog');
  if(!dialog?.open)return;
  const card=this._heatingCards?.[0];
  if(!card?.isConnected)return;
  const history=card.shadowRoot?.querySelector('state-history-charts');
  const timeline=history?.shadowRoot?.querySelector('state-history-chart-timeline');
  const line=history?.shadowRoot?.querySelector('state-history-chart-line');
  const chart=line?.shadowRoot?.querySelector('ha-chart-base')?.chart;
  const states=history?.historyData?.timeline?.find(row=>row.entity_id===HEATING_WINDOW_CONTACT)?.data;
  const from=line?.startTime?.getTime();
  const until=line?.endTime?.getTime();
  if(!timeline||!states?.length||!chart||!Number.isFinite(from)||!Number.isFinite(until))return;

  // Use the rendered grid so resize and zoom keep the bands on the time axis.
  const grid=chart.getModel()?.getComponent('grid',0)?.coordinateSystem?.getRect();
  if(!grid?.width||!grid.height)return;
  const canvasRoot=chart.getDom();
  let overlay=canvasRoot.querySelector('.atlas-window-bands');
  if(!overlay){
   overlay=document.createElement('div');
   overlay.className='atlas-window-bands';
   overlay.setAttribute('aria-hidden','true');
   overlay.style.cssText='position:absolute;pointer-events:none;overflow:hidden;z-index:1';
   canvasRoot.append(overlay);
   chart.on('datazoom',()=>this._drawHeatingWindowBands());
  }

  const bands=[];
  for(const [i,state] of states.entries()){
   if(state.state!=='on')continue;
   const start=Math.max(from,state.last_changed);
   const end=Math.min(until,states[i+1]?.last_changed??until);
   if(end<=start)continue;
   const xStart=chart.convertToPixel({xAxisIndex:0},start)-grid.x;
   const xEnd=chart.convertToPixel({xAxisIndex:0},end)-grid.x;
   const left=Math.max(0,xStart);
   const right=Math.min(grid.width,xEnd);
   if(right>left)bands.push([left,Math.max(1,right-left)]);
  }
  const signature=JSON.stringify([grid.x,grid.y,grid.width,grid.height,bands]);
  if(overlay.dataset.layout!==signature){
   overlay.dataset.layout=signature;
   Object.assign(overlay.style,{left:grid.x+'px',top:grid.y+'px',width:grid.width+'px',height:grid.height+'px'});
   overlay.replaceChildren(...bands.map(([left,width])=>{
    const band=document.createElement('div');
    band.style.cssText='position:absolute;top:0;bottom:0;box-sizing:border-box;background:rgba(99,217,237,.22);border-inline:1px solid rgba(99,217,237,.85)';
    band.style.left=left+'px';
    band.style.width=width+'px';
    return band;
   }));
  }
  const row=timeline.closest('.entry-container')||timeline;
  row.style.display='none';
  dialog.querySelector('.heating-window-legend').hidden=false;
 }
 async _heatingHistory(hours){if(![24,168].includes(hours))return;this._heatingHours=hours;const container=this.shadowRoot.querySelector('.heating-history');if(!container)return;const generation=this._heatingHistoryGeneration=(this._heatingHistoryGeneration||0)+1;container.textContent='Načítám historii…';this.shadowRoot.querySelectorAll('[data-heating-hours]').forEach(b=>b.classList.toggle('selected',Number(b.dataset.heatingHours)===hours));try{const helpers=await window.loadCardHelpers();if(generation!==this._heatingHistoryGeneration)return;this._heatingCards=[helpers.createCardElement({type:'history-graph',title:'Pokojová a požadovaná teplota',hours_to_show:hours,label_position:'below',entities:[{entity:HEATING_ENTITY,name:'Termostat'},{entity:HEATING_WINDOW_CONTACT,name:'Okno'}]}),helpers.createCardElement({type:'history-graph',title:'Modulace hořáku',hours_to_show:hours,min_y_axis:0,max_y_axis:100,entities:[{entity:'sensor.example_heating_level',name:'Modulace hořáku'}]})];const legend=document.createElement('div');legend.className='heating-history-key';legend.innerHTML='<p class="heating-shading-legend"><span aria-hidden="true"></span>Termostat požaduje topení</p><p class="heating-shading-legend heating-window-legend" hidden><span aria-hidden="true"></span>Otevřené okno v ložnici</p>';container.replaceChildren(this._heatingCards[0],legend,this._heatingCards[1]);this._heatingCards.forEach(c=>{c.hass=this._hass;});}catch{if(generation===this._heatingHistoryGeneration)container.textContent='Historii se nepodařilo načíst. Zkus znovu vybrat období.';}}
 _cellarState(){const on=id=>this._s(id)?.state==='on',hall=on(CELLAR_LIGHTS[0][0]),rooms=CELLAR_LIGHTS.slice(1).some(([id])=>on(id)),unknown=CELLAR_LIGHTS.some(([id])=>!['on','off'].includes(this._s(id)?.state));return {on:hall||rooms,motion:CELLAR_MOTION.some(on),text:hall&&rooms?'Rozsvíceno sklep chodba i místnosti':hall?'Rozsvíceno sklep chodba':rooms?'Rozsvíceno sklep místnosti':unknown?'Stav světel neznámý':'Zhasnuto'};}
 _openCellar(){let d=this.shadowRoot.querySelector('.cellar-dialog');if(!d){d=document.createElement('dialog');d.className='cellar-dialog';d.setAttribute('aria-labelledby','cellar-title');d.innerHTML=`<div class="minutka-header"><h2 id="cellar-title">Světla ve sklepě</h2><button data-cellar-close="yes" aria-label="Zavřít sklep">${ai('close')}</button></div><div class="cellar-lights">${CELLAR_LIGHTS.map(([id,name])=>`<button data-cellar-toggle="${id}" role="switch" aria-label="${name}" aria-checked="false">${ai('bulb')}<strong>${name}</strong><span class="cellar-light-state"></span><span class="switch"></span></button>`).join('')}</div><p class="cellar-footnote">Každé světlo můžeš ovládat také jeho tlačítkem ve sklepě.</p>`;this.shadowRoot.append(d);}this._updateCellar();if(!d.open)d.showModal();}
 _updateCellar(){const d=this.shadowRoot.querySelector('.cellar-dialog');if(!d)return;d.querySelectorAll('[data-cellar-toggle]').forEach(b=>{const v=this._s(b.dataset.cellarToggle)?.state,on=v==='on',known=['on','off'].includes(v);b.disabled=!known;b.classList.toggle('on',on);b.setAttribute('aria-checked',String(on));b.querySelector('.cellar-light-state').textContent=known?(on?'Rozsvíceno':'Zhasnuto'):'Nedostupné';});}
 _openCallDialog(){const dialog=this.shadowRoot.querySelector('.call-dialog');if(dialog&&!dialog.open)dialog.showModal();}
 async _callDad(reason){const label=CALL_REASONS[reason],dialog=this.shadowRoot.querySelector('.call-dialog');if(!label||this._callBusy||!this._hass)return;this._callBusy=true;dialog?.querySelectorAll('button').forEach(button=>button.disabled=true);try{await this._hass.callService('notify','mobile_app_phone_1',{title:'Upozornění z tabletu',message:label,data:{tag:'tablet_notification_'+Date.now()}});dialog?.close();this._toast('Odesláno: '+label);}catch{this._toast('Upozornění se nepodařilo odeslat. Zkus to znovu.');}finally{this._callBusy=false;dialog?.querySelectorAll('button').forEach(button=>button.disabled=false);}}
 _toast(text){const e=this.shadowRoot.querySelector('.toast');e.textContent=text;e.hidden=false;clearTimeout(this._toastTimer);this._toastTimer=setTimeout(()=>{e.hidden=true;},4500);}

 _minutkaTime(seconds){seconds=Math.max(0,Math.ceil(seconds));const h=Math.floor(seconds/3600),m=Math.floor(seconds%3600/60),s=seconds%60;return(h?String(h).padStart(2,'0')+':':'')+String(m).padStart(2,'0')+':'+String(s).padStart(2,'0');}
 _armMinutkaSound(){const AudioClass=window.AudioContext||window.webkitAudioContext;if(!AudioClass)return;try{this._minutkaAudio=this._minutkaAudio||new AudioClass();if(this._minutkaAudio.state==='suspended')this._minutkaAudio.resume();}catch{}}
 _playMinutkaSound(){this._armMinutkaSound();const context=this._minutkaAudio;if(!context)return;try{const start=context.currentTime+.03,tones=[0,.22,.44,1,1.22,1.44,2,2.22,2.44];tones.forEach((offset,i)=>{const oscillator=context.createOscillator(),gain=context.createGain(),at=start+offset;oscillator.type='sine';oscillator.frequency.setValueAtTime(i%3===2?1175:880,at);gain.gain.setValueAtTime(.0001,at);gain.gain.exponentialRampToValueAtTime(.34,at+.025);gain.gain.exponentialRampToValueAtTime(.0001,at+.17);oscillator.connect(gain);gain.connect(context.destination);oscillator.start(at);oscillator.stop(at+.19);});if(typeof navigator!=='undefined'&&navigator.vibrate)navigator.vibrate([180,90,180,420,180,90,180,420,250]);}catch{}}
 _serverNow(){return(Date.now()+(this._serverClockOffset||0))/1000;}
 async _syncServerClock(){if(this._serverClockSyncBusy||typeof fetch!=='function'||typeof location==='undefined')return;this._serverClockSyncBusy=true;const started=Date.now();try{const response=await fetch(location.origin+'/',{cache:'no-store',credentials:'same-origin'}),serverDate=Date.parse(response.headers.get('Date')||'');response.body?.cancel();const finished=Date.now();if(Number.isFinite(serverDate)){this._serverClockOffset=serverDate+500-(started+finished)/2;this._serverClockSyncAt=finished;this._updateMinutky();}}catch{}finally{this._serverClockSyncBusy=false;}}
 _minutkaDefault(n){return MINUTKA_DEFAULT_RECIPIENT[n]||'none';}
 _minutkaState(n){const suffix='tablet_minutka_'+n,phase=this._s('input_select.'+suffix+'_stav')?.state,timerState=this._s('timer.'+suffix),finish=timerState?.attributes?.finishes_at,finishTimestamp=finish?Date.parse(finish)/1000:NaN,helperTimestamp=Number(this._s('input_datetime.'+suffix+'_konec')?.attributes?.timestamp);return {phase:phase||'unavailable',note:this._s('input_text.'+suffix+'_poznamka')?.state||'',recipient:this._s('input_select.'+suffix+'_mobil')?.state||'none',deadline:Number.isFinite(finishTimestamp)?finishTimestamp:Number.isFinite(helperTimestamp)?helperTimestamp:0,timer:timerState?.state};}
 _updateMinutky(){if(!this._mounted||!this._hass)return;const badge=this.shadowRoot.querySelector('.minutka-badge');if(!badge)return;let active=0,done=0,nearest=Infinity,justDone=false,tabletAlarm=false;this._minutkaPhases=this._minutkaPhases||{};for(const n of [1,2,3]){const s=this._minutkaState(n),card=this.shadowRoot.querySelector('[data-minutka-slot="'+n+'"]');if(!card)continue;const previousPhase=this._minutkaPhases[n],running=s.phase==='running',finished=s.phase==='done',ready=s.phase==='ready',remaining=Math.max(0,s.deadline-this._serverNow());if(running){active++;nearest=Math.min(nearest,remaining);}if(finished){done++;if(previousPhase==='running'){justDone=true;if(s.recipient==='none')tabletAlarm=true;}}if(ready&&previousPhase&&previousPhase!=='ready')card.querySelector('[data-recipient]').value=this._minutkaDefault(n);this._minutkaPhases[n]=s.phase;card.querySelector('.minutka-phase').textContent=running?(s.timer==='paused'?'Pozastavená':remaining>0?'Běží':'Dokončuji…'):finished?'Hotovo':ready?'Připravená':'Nedostupná';card.querySelector('.minutka-setup').hidden=!ready;card.querySelector('.minutka-running').hidden=ready;card.querySelector('.minutka-countdown').textContent=finished?'Hotovo':running?this._minutkaTime(remaining):'—';card.querySelector('.minutka-note').textContent=s.note==='unknown'?'':s.note;card.querySelector('.minutka-target').textContent=finished?'Čas vypršel · '+({phone_1:'Telefon 1',phone_2:'Telefon 2',none:'Jen tablet'}[s.recipient]||''):running?'Upozornění: '+({phone_1:'Telefon 1',phone_2:'Telefon 2',none:'Jen tablet'}[s.recipient]||''):'Minutka není dostupná';const start=card.querySelector('[data-minutka="start"]'),extend=card.querySelector('[data-minutka="extend"]'),cancel=card.querySelector('[data-minutka="cancel"]');start.hidden=!ready;extend.hidden=!running&&!finished;extend.disabled=!!this._minutkaBusy?.[n]||(running&&(remaining<=0||s.timer==='paused'));cancel.hidden=!running&&!finished;cancel.textContent=finished?'Hotovo':'Zrušit';start.disabled=!!this._minutkaBusy?.[n]||!this._s('script.tablet_minutka_command');cancel.disabled=!!this._minutkaBusy?.[n];}badge.hidden=active+done===0;badge.textContent=done?'!':String(active);this.shadowRoot.querySelector('.home-mark').classList.toggle('minutka-done',done>0);this.shadowRoot.querySelector('.minutka-peek').textContent=done?'Hotovo':active?this._minutkaTime(nearest):'';if(tabletAlarm)this._playMinutkaSound();if(justDone){const dialog=this.shadowRoot.querySelector('.minutka-dialog');if(!dialog.open&&!this.shadowRoot.querySelector('.camera-dialog').open)dialog.showModal();}}
 async _minutkaAction(command,n){const dialog=this.shadowRoot.querySelector('.minutka-dialog');if(command==='open'){this._armMinutkaSound();this._updateMinutky();if(!dialog.open)dialog.showModal();return;}if(command==='close'){dialog.close();return;}if(![1,2,3].includes(n)||this._minutkaBusy?.[n]||!this._hass)return;const state=this._minutkaState(n),card=this.shadowRoot.querySelector('[data-minutka-slot="'+n+'"]');let data={command,slot:n};if(command==='start'){if(state.phase!=='ready')return;const inputs=['[data-hours]','[data-minutes]','[data-seconds]'].map(s=>card.querySelector(s));if(inputs.some(e=>!e.checkValidity())){inputs.find(e=>!e.checkValidity()).reportValidity();return;}const [h,m,s]=inputs.map(e=>Number(e.value)),seconds=h*3600+m*60+s;if(!Number.isInteger(seconds)||seconds<1||seconds>86400){this._toast('Nastav čas delší než nula.');return;}data={...data,seconds,note:card.querySelector('[data-note]').value.trim().slice(0,120),recipient:card.querySelector('[data-recipient]').value};if(!['phone_1','phone_2','none'].includes(data.recipient))return;if(data.recipient==='none')this._armMinutkaSound();}else if(command==='extend'&&state.phase==='done'){data={command:'snooze',slot:n,token:String(Math.floor(state.deadline))};}else if(!['extend','cancel'].includes(command))return;this._minutkaBusy=this._minutkaBusy||{};this._minutkaBusy[n]=true;this._updateMinutky();try{await this._hass.callService('script','tablet_minutka_command',data);}catch{this._toast('Minutku se nepodařilo změnit. Zkus to znovu.');}finally{this._minutkaBusy[n]=false;this._updateMinutky();}}
 async _prepareCameras(){if(!this.isConnected||!this._hass||this._cameraLoading||this._cameraNodes.length)return;this._cameraLoading=true;const gen=this._generation;try{if(!customElements.get('ha-camera-stream')){const helper=await window.loadCardHelpers();helper.createCardElement({type:'picture-entity',entity:CAMERAS[0][0],camera_view:'live',show_name:false,show_state:false});await Promise.race([customElements.whenDefined('ha-camera-stream'),new Promise((_,reject)=>setTimeout(()=>reject(new Error('camera timeout')),15000))]);}if(!this.isConnected||gen!==this._generation||this._cameraNodes.length)return;CAMERAS.forEach(([id])=>{const slot=this.shadowRoot.querySelector(`[data-camera="${id}"]`);const node=this._makeStream(id);slot.append(node);this._cameraNodes.push({node,id});});}catch{this.shadowRoot.querySelectorAll('.cam-message').forEach(e=>{e.textContent='Klepnutím otevřít kameru';});}finally{if(gen===this._generation)this._cameraLoading=false;}}
 _makeStream(id){const node=document.createElement('ha-camera-stream');node.hass=this._hass;node.stateObj=this._s(id);node.muted=true;node.controls=false;node.fitMode='cover';node.style.cssText='width:100%;height:100%;display:block';return node;}
 _openCamera(id){if(!customElements.get('ha-camera-stream'))return this._info(id);const dialog=this.shadowRoot.querySelector('.camera-dialog');dialog.querySelector('strong').textContent=CAMERAS.find(c=>c[0]===id)?.[1]||'Kamera';const stream=this._makeStream(id);stream.fitMode='contain';stream.controls=true;dialog.querySelector('.dialog-video').replaceChildren(stream);if(typeof dialog.showModal==='function')dialog.showModal();else this._info(id);}
 _closeCamera(){this.shadowRoot.querySelector('.dialog-video').replaceChildren();}
 _energyZone(){return this._hass?.config?.time_zone||'Europe/Prague';}
 _energyKey(date){return new Intl.DateTimeFormat('sv-SE',{timeZone:this._energyZone()}).format(date);}
 _energyToday(){return this._energyKey(new Date());}
 _energyDate(key){return new Intl.DateTimeFormat('cs-CZ',{day:'numeric',month:'long',timeZone:'UTC'}).format(new Date(key+'T12:00:00Z'));}
 _aggregateEnergy(history,keys){const byId=new Map(history.filter(series=>series.length).map(series=>[series[0].entity_id,series.map(state=>({key:this._energyKey(new Date(state.last_changed||state.last_updated)),state:state.state})).filter(x=>keys.includes(x.key)||x.key<keys[0])]));return keys.map(key=>{const values={};for(const [id,series] of byId){let latest;for(const sample of series){if(sample.key>key)break;latest=sample.state;}const n=latest!==undefined&&String(latest).trim()!==''?Number(latest):NaN;values[id]=Number.isFinite(n)&&n>=0?n:null;}return {key,values};});}
 _selectEnergyDay(key){if(key!==this._energyToday()&&!this._energyDays?.some(d=>d.key===key))return;this._energySelected=key===this._energyToday()?null:key;this._updateEnergy();this._renderEnergyBars();}
 _updateEnergy(){const today=this._energyToday(),key=this._energySelected||today,live=key===today,day=this._energyDays?.find(d=>d.key===key);const value=id=>live?this._number(id):day?.values[id]??null;const format=(id,d)=>{const n=value(id);return n===null?'—':new Intl.NumberFormat('cs-CZ',{maximumFractionDigits:d,minimumFractionDigits:d}).format(n);};this._text('#energy-heading',live?'Dnešní spotřeba':'Spotřeba · '+this._energyDate(key));this._text('#energy-caption',live?'Celkem za dnešek':'Celkem za den');this._text('#cost',format(ENERGY_TOTAL,0));for(const [name,id,cost,d] of ENERGY_METRICS){this._text('#'+name+'-amount',format(id,d));this._text('#'+name+'-cost',format(cost,0));}const back=this.shadowRoot.querySelector('[data-energy-today]');if(back)back.hidden=live;this.shadowRoot.querySelectorAll('.energy .total[data-info]').forEach(b=>b.disabled=!live);}
 _renderEnergyBars(){if(!this._energyDays)return;const today=this._energyToday(),selected=this._energySelected||today,values=this._energyDays.map(d=>d.key===today?this._number(ENERGY_TOTAL):d.values[ENERGY_TOTAL]??null),max=Math.max(1,...values.filter(n=>n!==null)),bars=this.shadowRoot.querySelector('.bars');bars.replaceChildren();this._energyDays.forEach((day,i)=>{const n=values[i],col=document.createElement('button');col.className='bar-col'+(day.key===selected?' selected':'');col.dataset.energyDay=day.key;col.title=this._energyDate(day.key)+': '+(n===null?'bez dat':Math.round(n)+' Kč');col.setAttribute('aria-label',col.title);col.setAttribute('aria-pressed',String(day.key===selected));const bar=document.createElement('span');bar.className='bar';bar.style.height=(n===null?0:Math.max(2,n/max*72))+'%';const label=document.createElement('span');label.className='bar-label';label.textContent=new Intl.DateTimeFormat('cs-CZ',{weekday:'short',timeZone:'UTC'}).format(new Date(day.key+'T12:00:00Z')).replace('.','');col.append(bar,label);bars.append(col);});}
 _temperatureSpark(series,start,end,outdoor){
  if(outdoor)return this._temperatureTrend(series,start,end);
  const vals=series.map(x=>Number(x.state)).filter(Number.isFinite);if(vals.length<2)return [];
  const step=Math.max(1,Math.floor(vals.length/50)),points=vals.filter((_,i)=>i%step===0),min=Math.min(...points),max=Math.max(...points);
  return [points.map((v,i)=>(i/(points.length-1)*120).toFixed(1)+','+(21-(v-min)/(max-min||1)*18).toFixed(1)).join(' ')];
 }
 _temperatureTrend(series,start,end){
  if(!(end>start))return [];
  const samples=series.map(s=>({time:Date.parse(s.last_changed||s.last_updated),value:String(s.state).trim()!==''&&Number.isFinite(Number(s.state))?Number(s.state):null})).filter(s=>Number.isFinite(s.time)).sort((a,b)=>a.time-b.time);
  const width=1800000,buckets=Array.from({length:Math.ceil((end-start)/width)},()=>({sum:0,duration:0}));
  // History states describe intervals, so frequent updates must not get extra weight.
  samples.forEach((sample,i)=>{let from=Math.max(start,sample.time);const to=Math.min(end,samples[i+1]?.time??end);if(sample.value===null||to<=from)return;while(from<to){const index=Math.floor((from-start)/width),stop=Math.min(to,start+(index+1)*width);buckets[index].sum+=sample.value*(stop-from);buckets[index].duration+=stop-from;from=stop;}});
  const points=buckets.map((b,i)=>b.duration?{time:Math.min(end,start+(i+.5)*width),value:b.sum/b.duration}:null),values=points.filter(Boolean).map(p=>p.value);if(values.length<2)return [];
  const low=Math.min(...values),high=Math.max(...values),span=Math.max(2,high-low),center=(low+high)/2,groups=[];let group=[];
  for(const point of points){if(!point){if(group.length>1)groups.push(group.join(' '));group=[];continue;}group.push(((point.time-start)/(end-start)*120).toFixed(1)+','+(12-(point.value-center)/span*18).toFixed(1));}if(group.length>1)groups.push(group.join(' '));return groups;
 }
 async _loadHistory(){if(!this.isConnected||!this._hass||this._historyBusy||Date.now()-this._historyAt<300000)return;this._historyBusy=true;this._historyAt=Date.now();const now=new Date(),dayStart=new Date(now.getTime()-8*86400000);const tempStart=new Date(now.getTime()-86400000);try{const results=await Promise.allSettled([this._hass.callApi('GET',`history/period/${dayStart.toISOString()}?filter_entity_id=${[ENERGY_TOTAL,...ENERGY_METRICS.flatMap(([,id,cost])=>[id,cost])].join(",")}&end_time=${now.toISOString()}&minimal_response&no_attributes`),this._hass.callApi('GET',`history/period/${tempStart.toISOString()}?filter_entity_id=sensor.example_outdoor_temperature,sensor.example_indoor_temperature&end_time=${now.toISOString()}&minimal_response&no_attributes`)]);if(!this.isConnected)return;
 if(results[0].status==='fulfilled'){const today=this._energyToday(),anchor=new Date(today+'T12:00:00Z'),keys=Array.from({length:7},(_,i)=>{const d=new Date(anchor);d.setUTCDate(d.getUTCDate()-6+i);return d.toISOString().slice(0,10);});this._energyDays=this._aggregateEnergy(results[0].value,keys);if(this._energySelected&&!keys.includes(this._energySelected))this._energySelected=null;this._updateEnergy();this._renderEnergyBars();}else this._text('#history-label','Historie není dostupná');
 if(results[1].status==='fulfilled')for(const series of results[1].value){const id=series[0]?.entity_id,outdoor=id==='sensor.example_outdoor_temperature',sel=outdoor?'#outside-spark':'#inside-spark',svg=this.shadowRoot.querySelector(sel);if(!svg)continue;svg.replaceChildren();svg.setAttribute('aria-label',outdoor?'Průměrná teplota za posledních 24 hodin':'Teplota za posledních 24 hodin');for(const coords of this._temperatureSpark(series,tempStart.getTime(),now.getTime(),outdoor)){const line=document.createElementNS('http://www.w3.org/2000/svg','polyline');line.setAttribute('points',coords);line.setAttribute('fill','none');line.setAttribute('stroke','currentColor');line.setAttribute('stroke-width','1.7');svg.append(line);}}
 }finally{this._historyBusy=false;}}
}
if(!customElements.get('kitchen-atlas'))customElements.define('kitchen-atlas',KitchenAtlas);
window.customCards=window.customCards||[];window.customCards.push({type:'kitchen-atlas',name:'Kitchen Atlas',description:'Vlastní kuchyňský přehled pro tablet na šířku'});
