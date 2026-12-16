// PLACEHOLDER - PART 1: PARSER
const APP_VERSION = '2026_12_16_08'
const MACHINE_KEYS = new Set(['async_io_limit','build_version','clocksource.current_clocksource','cpu_clock','cpu_cores','cpu_flags','cpu_manufacturer','cpu_model','cpu_sockets','cpu_summary','cpu_threads','hw_manufacturer','hw_model','kernel.numa_balancing','kernel.shmall','kernel.shmmax','kernel.shmmni','kernel.transparent_hugepage.enabled','mem_phys','mem_swap','memory_map_area_limit','open_file_limit','os_cpe_name','os_kernel_version','os_name','os_ppms_name','os_rlimit_nofile','os_user','platform','sap_retrieval_path','sap_retrieval_path_shared','sid','sapsystem','start_time','timezone_base_name','timezone_dst_name','timezone_name','timezone_offset','timezone_tz_name','topology_mem_info','topology_mem_type'])
const NETWORK_KEYS = new Set(['net_domain','net_hostnames','net_ip_addresses','net_nameserver_bindings','net_port_ephemeral_max_count','net_port_ranges','net_port_unreserved_ranges','net_publicname','net_publicports','net_realhostname','net.core.somaxconn','net.ipv4.tcp_max_syn_backlog','net.ipv4.tcp_rmem','net.ipv4.tcp_syn_retries','net.ipv4.tcp_timestamps','net.ipv4.tcp_tw_recycle','net.ipv4.tcp_tw_reuse','net.ipv4.tcp_window_scaling','net.ipv4.tcp_wmem'])

function getIndent(line){const m=line.match(/^(\s*)/);return m?m[1].length:0}
function parseLine(line){const t=line.trim();const eq=t.indexOf('=');if(eq===-1)return{key:t,value:null};return{key:t.substring(0,eq),value:t.substring(eq+1)}}

function buildRawTree(lines){
  const root=[],stack=[];let n=0
  for(const line of lines){const trimmed=line.trim();if(!trimmed)continue;const indent=getIndent(line);const node={key:'n'+(n++),title:trimmed,level:indent,children:[]};while(stack.length>0&&stack[stack.length-1].indent>=indent)stack.pop();if(stack.length===0)root.push(node);else stack[stack.length-1].node.children.push(node);stack.push({node,indent})}
  return root
}

function parseTopology(content){
  const lines=content.split('\n').map(l=>l.replace(/\r$/,''))
  const result={tenants:[],hosts:[],replicationRows:[],replicationRowsMain:[],rawTree:[],backupCatalogTypes:{},allMasters:''}
  result.rawTree=buildRawTree(lines)
  extractStructuredData(lines,result)
  return result
}

function extractStructuredData(lines,result){
  const aml=lines.find(l=>l.trim().startsWith('active_master='));if(aml)result.activeMaster=aml.trim().replace('active_master=','').split(':')[0]
  const allML=lines.find(l=>l.trim().startsWith('all_masters='));if(allML)result.allMasters=allML.trim().replace('all_masters=','')
  for(const line of lines){const t=line.trim();if(!result.systemSID&&t.startsWith('sid='))result.systemSID=t.replace('sid=','').trim();if(!result.hanaVersion&&t.startsWith('build_version='))result.hanaVersion=t.replace('build_version=','').trim();if(result.systemSID&&result.hanaVersion)break}
  let inDc=false,inMode=false,inOpmode=false;const modeVals=[],opmodeVals=[]
  for(const line of lines){const indent=getIndent(line);const{key,value}=parseLine(line);if(indent===2&&key==='datacenters'&&value===null){inDc=true;continue}if(inDc&&indent<=2&&value===null&&key!=='datacenters'&&key!=='')inDc=false;if(!inDc)continue;if(indent===4&&key==='mode'&&value===null){inMode=true;inOpmode=false;continue}if(indent===4&&key==='opmode'&&value===null){inOpmode=true;inMode=false;continue}if(indent===4&&key!=='mode'&&key!=='opmode'){inMode=false;inOpmode=false}if(inMode&&indent===6&&value!==null)modeVals.push(value);if(inOpmode&&indent===6&&value!==null)opmodeVals.push(value)}
  const uniqueModes=[...new Set(modeVals)],uniqueOpmodes=[...new Set(opmodeVals)]
  if(uniqueModes.length>0){const single=uniqueModes.length===1&&uniqueModes[0]==='primary'&&uniqueOpmodes.length===0;result.replicationStatus=single?'None (single site)':`Replication Mode: ${uniqueModes.join(' / ')} | Operation Mode: ${uniqueOpmodes.join(' / ')||'-'}`}
  let inDbs=false,curDbId='';const dbById={};result.backupCatalogTypes={}
  for(const line of lines){const indent=getIndent(line);const{key,value}=parseLine(line);if(indent===2&&key==='databases'&&value===null){inDbs=true;continue}if(inDbs&&indent===2&&value===null&&key!=='databases'&&key!=='')inDbs=false;if(!inDbs)continue;if(indent===4&&value===null){curDbId=key;dbById[curDbId]=dbById[curDbId]||{}}if(indent===6&&key==='name'&&value!==null)dbById[curDbId].name=value;if(indent===6&&key==='last_catalog_backup_type'&&value!==null)dbById[curDbId].bct=value}
  for(const entry of Object.values(dbById)){if(!entry.name)continue;if(entry.bct)result.backupCatalogTypes[entry.name]=entry.bct;if(entry.name!=='SYSTEMDB'&&!result.tenants.includes(entry.name))result.tenants.push(entry.name)}
  extractHosts(lines,result)
  result.replicationRows=extractReplication(lines)
  // for canvas: only use main block (before ~dc_topologies) to avoid cycles from multi-site perspectives
  const dcStart=lines.findIndex(l=>l.trimStart().startsWith('~dc_topologies'))
  const mainLines=dcStart>=0?lines.slice(0,dcStart):lines
  result.replicationRowsMain=extractReplication(mainLines)
}

function extractHosts(lines,result){
  const NON_SERVICE=new Set(['dc_mappings','dc_net_info','group','role','host_actual_roles','host_config_roles','host_config_subpath','subpath','worker_actual_groups','worker_config_groups'])
  const HOST_SCALAR=new Set(['host_actual_roles','host_config_roles','host_config_subpath','subpath','group','worker_actual_groups','worker_config_groups','role'])
  let inHost=false,cur=null,curSvc=null,curPort=null,inInfo=false,inDcNet=false
  for(const line of lines){
    const indent=getIndent(line);const{key,value}=parseLine(line)
    if(indent===2&&key==='host'&&value===null){inHost=true;continue}
    if(inHost&&indent===2&&value===null&&key!=='host'&&key!==''){if(cur){result.hosts.push(cur);cur=null}inHost=false;continue}
    if(!inHost)continue
    if(indent===4&&value===null){if(cur)result.hosts.push(cur);cur={name:key,services:[],machineMetadata:{},networkMetadata:{},hostMeta:{}};curSvc=null;curPort=null;inInfo=false;inDcNet=false;continue}
    if(!cur)continue
    if(indent===6&&value!==null&&HOST_SCALAR.has(key)){cur.hostMeta[key]=value;continue}
    if(indent===6&&value===null){if(key==='dc_net_info'){inDcNet=true;curSvc=null}else if(NON_SERVICE.has(key)){inDcNet=false;curSvc=null}else{inDcNet=false;curSvc=key;curPort=null;inInfo=false}continue}
    if(indent===8&&value===null&&curSvc){const p=parseInt(key);if(!isNaN(p)){curPort=p;inInfo=false}continue}
    if(indent===10&&key==='info'&&value===null){inInfo=true;continue}
    if(inInfo&&indent<=10&&indent!==12&&value===null)inInfo=false
    if(indent===10&&curSvc&&curPort!==null&&!inInfo&&value!==null){if(key==='active'&&value==='yes'){if(!cur.services.find(s=>s.name===curSvc&&s.port===curPort))cur.services.push({name:curSvc,port:curPort,database:''})}if(key==='database'){const s=cur.services.find(s=>s.name===curSvc&&s.port===curPort);if(s)s.database=value}}
    if(inInfo&&indent===12&&value!==null){if(MACHINE_KEYS.has(key)){if(key==='mem_phys'||key==='mem_swap'){const b=parseInt(value);cur.machineMetadata[key]=isNaN(b)?value:`${Math.round(b/(1024**3))} GB (${value})`}else cur.machineMetadata[key]=value}if(NETWORK_KEYS.has(key))cur.networkMetadata[key]=value}
    if(inDcNet&&(indent===10||indent===12)&&value!==null){if(NETWORK_KEYS.has(key)){if(cur.networkMetadata[key]){const ex=cur.networkMetadata[key].split(', ');if(!ex.includes(value))cur.networkMetadata[key]+=`, ${value}`}else cur.networkMetadata[key]=value}}
  }
  if(cur&&inHost)result.hosts.push(cur)
}

function extractReplication(allLines){
  const rows=[];const blocks=collectTopologyBlocks(allLines)
  for(const block of blocks){const br=extractReplicationFromBlock(block);for(const row of br){const dup=rows.some(r=>r.primaryHost===row.primaryHost&&r.primaryPort===row.primaryPort&&r.secondaryHost===row.secondaryHost&&r.volumeId===row.volumeId);if(!dup)rows.push(row)}}
  rows.sort((a,b)=>{if(a.primaryHost!==b.primaryHost)return a.primaryHost.localeCompare(b.primaryHost);return a.primaryPort-b.primaryPort})
  return rows
}

function collectTopologyBlocks(allLines){
  const blocks=[];const dcStart=allLines.findIndex(l=>l.trimStart().startsWith('~dc_topologies'))
  const main=dcStart>=0?allLines.slice(0,dcStart):allLines;blocks.push(main)
  if(dcStart<0)return blocks
  let cur=[]
  for(let i=dcStart+1;i<allLines.length;i++){const line=allLines[i];const indent=getIndent(line);const trimmed=line.trim();if(indent===4&&trimmed!==''&&!trimmed.includes('=')&&/^\d+$/.test(trimmed)){if(cur.length>0)blocks.push(cur);cur=[];continue}cur.push(line.length>=4?line.substring(4):line)}
  if(cur.length>0)blocks.push(cur)
  return blocks
}

function extractReplicationFromBlock(lines){
  const rows=[]
  const dbNames={};let inDbs=false,curDbId=''
  for(const line of lines){const indent=getIndent(line);const{key,value}=parseLine(line);if(indent===2&&key==='databases'&&value===null){inDbs=true;continue}if(inDbs&&indent===2&&value===null&&key!=='databases'&&key!=='')inDbs=false;if(!inDbs)continue;if(indent===4&&value===null)curDbId=key;if(indent===6&&key==='name'&&value!==null)dbNames[curDbId]=value}
  const siteMode={},siteName={},siteOpmode={},replicationChain={}
  let inDc2=false,inMode2=false,inName2=false,inOpmode2=false,inMaps=false,mapSrc=''
  for(const line of lines){const indent=getIndent(line);const{key,value}=parseLine(line);if(indent===2&&key==='datacenters'&&value===null){inDc2=true;continue}if(inDc2&&indent<=2&&value===null&&key!=='datacenters'&&key!==''){inDc2=false;continue}if(!inDc2)continue;if(indent===4){inMode2=key==='mode'&&value===null;inName2=key==='name'&&value===null;inOpmode2=key==='opmode'&&value===null;if(key==='mappings'&&value===null){inMaps=true;continue}else if(key!=='mappings')inMaps=false}if(inMode2&&indent===6&&value!==null)siteMode[key]=value.toUpperCase();if(inName2&&indent===6&&value!==null)siteName[key]=value;if(inOpmode2&&indent===6&&value!==null)siteOpmode[key]=value;if(inMaps&&indent===6&&value===null){mapSrc=key;replicationChain[key]=[];continue}if(inMaps&&indent===8&&value==='yes'&&replicationChain[mapSrc])replicationChain[mapSrc].push(key)}
  const primarySiteId=Object.entries(siteMode).find(([,m])=>m==='PRIMARY')?.[0]||'1'
  const RELEVANT=new Set(['nameserver','indexserver','xsengine']);const hostEntries=[]
  let inHS=false,curEnt=null,curSvcN='',inDcM=false,curS=null
  for(const line of lines){const indent=getIndent(line);const{key,value}=parseLine(line);if(indent===2&&key==='host'&&value===null){inHS=true;continue}if(inHS&&indent<=2&&value===null&&key!=='host'){inHS=false;continue}if(!inHS)continue;if(indent===4&&value===null){curEnt={dcMap:{},services:[]};hostEntries.push(curEnt);inDcM=false;curSvcN='';curS=null;continue}if(!curEnt)continue;if(indent===6&&key==='dc_mappings'&&value===null){inDcM=true;curSvcN='';continue}if(inDcM&&indent===6&&key!=='dc_mappings')inDcM=false;if(inDcM&&indent===8&&value!==null){curEnt.dcMap[key]=value;continue}if(indent===6&&value===null){inDcM=false;curSvcN=RELEVANT.has(key)?key:'';curS=null;continue}if(!curSvcN)continue;if(indent===8&&value===null){const p=parseInt(key);if(!isNaN(p)){curS={name:curSvcN,port:p,dbId:'',volume:''};curEnt.services.push(curS)}continue}if(indent===10&&curS&&value!==null){if(key==='database')curS.dbId=value;if(key==='volume')curS.volume=value}}
  for(const entry of hostEntries){const primH=entry.dcMap[primarySiteId];if(!primH)continue;for(const svc of entry.services){if(!svc.volume)continue;for(const[srcSite,targets]of Object.entries(replicationChain)){const pH=entry.dcMap[srcSite];if(!pH)continue;for(const tgt of targets){const sH=entry.dcMap[tgt];if(!sH)continue;const dbName=dbNames[svc.dbId]||(svc.dbId?svc.dbId:'SYSTEMDB');rows.push({database:dbName,primaryHost:pH,primaryPort:svc.port,serviceName:svc.name,volumeId:svc.volume,primarySiteId:parseInt(srcSite)||1,primarySiteName:siteName[srcSite]||`Site ${srcSite}`,secondaryHost:sH,secondaryPort:svc.port,secondarySiteId:parseInt(tgt)||2,secondarySiteName:siteName[tgt]||`Site ${tgt}`,secondaryActive:'YES',replicationMode:siteMode[tgt]||'UNKNOWN',operationMode:siteOpmode[tgt]||'',replicationStatus:'ACTIVE',statusDetails:'',fullySynced:false})}}}}
  const volInSync={};let inVols=false,curVId2='',inDcCfg=false,dcCfgSite=''
  for(const line of lines){const indent=getIndent(line);const{key,value}=parseLine(line);if(indent===2&&key==='volumes'&&value===null){inVols=true;continue}if(inVols&&indent<=2&&value===null&&key!=='volumes'&&key!==''){inVols=false;continue}if(!inVols)continue;if(indent===4&&value===null){curVId2=key;volInSync[key]={};inDcCfg=false;continue}if(indent===6&&key==='dc_config'&&value===null){inDcCfg=true;continue}if(indent===6&&key!=='dc_config')inDcCfg=false;if(inDcCfg&&indent===8&&value===null){dcCfgSite=key;continue}if(inDcCfg&&indent===10&&key==='in_sync'&&value!==null)volInSync[curVId2][dcCfgSite]=value==='yes'}
  for(const row of rows){const sm=volInSync[row.volumeId];const ts=String(row.secondarySiteId);if(sm&&sm[ts]!==undefined){row.fullySynced=sm[ts]}else{for(const[vId,sm2]of Object.entries(volInSync)){const parts=vId.split(':');if(parts[parts.length-1]===row.volumeId||parts[0]===row.volumeId){if(sm2[ts]!==undefined){row.fullySynced=sm2[ts];break}}}}}
  return rows
}

function toInt(s){if(!s||s==='-')return null;const n=parseInt(s);return isNaN(n)?null:n}
function extractRawBytes(stored){const m=stored.match(/\((\d+)\)/);if(m)return parseInt(m[1])||0;return parseInt(stored)||0}

function checkTcpIpParameters(net){
  const items=[]
  const checks=[['net.core.somaxconn',v=>toInt(v)>=4096,'>= 4096','2382421',v=>`Value ${toInt(v)} below 4096`],['net.ipv4.tcp_max_syn_backlog',v=>toInt(v)>=8192,'>= 8192','2382421',v=>`Value ${toInt(v)} below 8192`],['net.ipv4.tcp_window_scaling',v=>v==='1','1','2382421',()=>'Should be 1'],['net.ipv4.tcp_timestamps',v=>v==='1','1','2382421',()=>'Should be 1'],['net.ipv4.tcp_tw_recycle',v=>v==='-'||v==='0','- or 0','2382421',v=>`Value "${v}" can cause TCP issues`],['net.ipv4.tcp_syn_retries',v=>toInt(v)===8,'8','2382421',v=>`Value ${toInt(v)} differs from 8`]]
  for(const[k,ok,exp,note,warn]of checks){const v=net[k];if(v){const pass=ok(v);items.push({label:k,currentValue:v,expectedValue:exp,status:pass?'ok':'warning',sapNote:note,warning:pass?null:warn(v)})}}
  function tcpBufCheck(label,val){
    if(!val)return null
    const p=val.trim().split(/\s+/)
    const max=p.length===3?parseInt(p[2]):null
    if(max===null)return{label,currentValue:val,expectedValue:'see description',status:'warning',sapNote:'2382421',warning:'Could not parse value'}
    const maxMB=(max/1048576).toFixed(1)
    const ok=max>=4194304
    // Build descriptive warning/info text
    const desc=`Your current maximum is ${maxMB} MB. `+
      `Given a 10 GBit/s connection with a latency of 1 ms, the required maximum would be 10 GBit/s × 1 ms = 1.25 MB, therefore a setting of ${maxMB} MB is more than sufficient for this case. `+
      `If you want to saturate a 1 GBit/s connection with a latency of 100 ms, the required maximum is 1 GBit/s × 100 ms = 12.5 MB${max>=13107200?' — current setting is fine.':', so the setting should be adjusted to at least 12.5 MB.'} `+
      `The minimum and default buffer sizes do not need to be adjusted.`
    return{label,currentValue:val,expectedValue:`current max: ${maxMB} MB`,status:ok?'ok':'warning',sapNote:'2382421',warning:ok?null:desc,_infoText:desc}
  }
  const rmem=net['net.ipv4.tcp_rmem'];if(rmem){const r=tcpBufCheck('net.ipv4.tcp_rmem',rmem);if(r)items.push(r)}
  const wmem=net['net.ipv4.tcp_wmem'];if(wmem){const r=tcpBufCheck('net.ipv4.tcp_wmem',wmem);if(r)items.push(r)}
  const reuse=net['net.ipv4.tcp_tw_reuse'];if(reuse){const v=toInt(reuse),ok=v!==null&&v>=1;items.push({label:'net.ipv4.tcp_tw_reuse',currentValue:reuse,expectedValue:'2 (SLES 15 SP2+) or 1',status:ok?'ok':'warning',sapNote:'2382421',warning:ok?null:'Recommended >= 1 (value 2 for SLES 15 SP2+).'})}
  return items
}

function checkKernelParameters(mach){
  const items=[]
  const numa=mach['kernel.numa_balancing'];if(numa)items.push({label:'kernel.numa_balancing',currentValue:numa,expectedValue:'0',status:numa==='0'?'ok':'warning',sapNote:'2382421',warning:numa!=='0'?`NUMA balancing enabled (${numa})`:null})
  const shmmax=mach['kernel.shmmax'];if(shmmax){const v=parseInt(shmmax)||0,ok=v>=1073741824;items.push({label:'kernel.shmmax',currentValue:shmmax,expectedValue:'>= 1 GB',status:ok?'ok':'warning',sapNote:'SAP HANA Platform',warning:ok?null:`Value ${v.toLocaleString()} below 1 GB`})}
  const shmmni=mach['kernel.shmmni'];if(shmmni){const v=parseInt(shmmni)||0,ok=v===32768;items.push({label:'kernel.shmmni',currentValue:shmmni,expectedValue:'32768',status:ok?'ok':'warning',sapNote:'SAP HANA Platform',warning:ok?null:`Value ${v} differs from 32768`})}
  const shmall=mach['kernel.shmall'],memB=extractRawBytes(mach['mem_phys']||'')
  if(shmall&&memB>0){const TB35=35.5*1099511627776;let exp;if(memB>=TB35){const sm=parseInt(mach['kernel.shmmax']||'0')||0,sn=parseInt(mach['kernel.shmmni']||'0')||0;exp=sm>0&&sn>0?Math.floor(sm*sn/65536):0}else exp=Math.floor(0.9*memB/4096);const ok=BigInt(shmall)>=BigInt(Math.floor(exp));items.push({label:'kernel.shmall',currentValue:shmall,expectedValue:`>= ${exp.toLocaleString()}`,status:ok?'ok':'warning',sapNote:'SAP HANA Platform',warning:ok?null:`Value may be below minimum ${exp.toLocaleString()}`})}
  const thp=mach['kernel.transparent_hugepage.enabled'];if(thp){const ok=thp.includes('[madvise]')||thp.trim()==='madvise';items.push({label:'Transparent Huge Pages (THP)',currentValue:thp,expectedValue:'always [madvise] never',status:ok?'ok':'warning',sapNote:'2131662',warning:ok?null:`Current: "${thp}". SAP recommends "always [madvise] never".`})}
  return items
}

// ============================================================
// HTML RENDERER
// ============================================================
function escHtml(s){return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')}
function escRegex(s){return String(s||'').replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}
function _fmtBytes(b){if(!b)return '';if(b<1024)return b+' B';if(b<1048576)return (b/1024).toFixed(1)+' KB';return (b/1048576).toFixed(1)+' MB'}
function tag(cls,text){return `<span class="tag ${cls}">${escHtml(text)}</span>`}
function monoCell(val){return `<span class="mono">${escHtml(val)}</span>`}
function renderDescTable(rows){if(!rows.length)return '<span style="color:#A19F9D;font-size:12px;">No data.</span>';let html='<table class="desc-table">';for(const[label,val,extra]of rows)html+=`<tr><td>${escHtml(label)}</td><td>${val}${extra||''}</td></tr>`;return html+'</table>'}
const SWAP_WARN=2*1024*1024*1024

const MACHINE_GROUPS=[
  {title:'Operating System',fields:[['os_name','OS Name'],['os_kernel_version','Kernel Version'],['os_cpe_name','CPE Name'],['os_ppms_name','PPMS Name'],['os_user','OS User'],['os_rlimit_nofile','File Limit (rlimit)'],['open_file_limit','Open File Limit'],['platform','Platform']]},
  {title:'Hardware',fields:[['hw_manufacturer','Manufacturer'],['hw_model','Model'],['cpu_model','CPU Model'],['cpu_manufacturer','CPU Manufacturer'],['cpu_summary','CPU Summary'],['cpu_sockets','CPU Sockets'],['cpu_cores','CPU Cores'],['cpu_threads','CPU Threads'],['cpu_clock','CPU Clock (MHz)']]},
  {title:'Memory',fields:[['mem_phys','Physical RAM'],['mem_swap','Swap Space'],['memory_map_area_limit','Memory Map Area Limit'],['async_io_limit','Async I/O Limit']]},
  {title:'SAP HANA',fields:[['build_version','HANA Version'],['sid','SID'],['sapsystem','System Nr.'],['sap_retrieval_path','Retrieval Path'],['sap_retrieval_path_shared','Shared Path'],['topology_mem_info','Topology Memory Info'],['topology_mem_type','Topology Memory Type'],['start_time','Start Time']]},
  {title:'Timezone',fields:[['timezone_name','Timezone'],['timezone_base_name','Base Name'],['timezone_dst_name','DST Name'],['timezone_offset','Offset (seconds)'],['timezone_tz_name','TZ Name']]},
]
const NETWORK_GROUPS=[{title:'Host Network',fields:[['net_hostnames','Hostnames'],['net_ip_addresses','IP Addresses'],['net_domain','Domain'],['net_publicname','Public Name'],['net_publicports','Public Ports'],['net_realhostname','Real Hostname'],['net_nameserver_bindings','Nameserver Bindings'],['net_port_ranges','Port Ranges'],['net_port_unreserved_ranges','Unreserved Port Ranges'],['net_port_ephemeral_max_count','Ephemeral Port Count']]}]

function renderMetaGroup(meta,group){
  const rows=[]
  for(const[key,label]of group.fields){const val=meta[key];if(!val)continue
    if(key==='mem_swap'){
      const bytes=extractRawBytes(val);const warn=bytes>SWAP_WARN
      const color=warn?'color:#D46B08;':''
      const tip=warn?` <span title="Swap > 2 GB — SAP Note 2779331" style="cursor:help">⚠️</span>`:''
      rows.push([label,`<span class="mono" style="${color}">${escHtml(val)}</span>`,tip])
    } else if(key==='timezone_offset'&&val){
      const secs=parseInt(val)
      if(!isNaN(secs)){
        const sign=secs>=0?'+':'-';const abs=Math.abs(secs)
        const h=Math.floor(abs/3600),m=Math.floor((abs%3600)/60)
        const utc=`UTC${sign}${h}${m>0?':'+String(m).padStart(2,'0'):''}`
        rows.push([label,`<span class="mono">${escHtml(val)}s &nbsp;<a href="https://www.timeanddate.com/time/utc-offsets.html" target="_blank" style="font-size:11px;">${utc}</a></span>`])
      } else rows.push([label,monoCell(val)])
    } else if(['timezone_name','timezone_base_name','timezone_dst_name'].includes(key)&&val&&val!=='-'){
      rows.push([label,`<a href="https://www.timeanddate.com/time/zones/${encodeURIComponent(val.toLowerCase())}" target="_blank" class="mono">${escHtml(val)}</a>`])
    } else rows.push([label,monoCell(val)])
  }
  return rows
}

function renderCollapsePanel(id,headerHtml,bodyHtml,open){return `<div class="collapse-panel${open?' open':''}" id="${id}"><div class="collapse-header" onclick="toggleCollapse('${id}')"><span>${headerHtml}</span><span class="collapse-arrow">&#9654;</span></div><div class="collapse-body">${bodyHtml}</div></div>`}

function renderParamChecks(items){
  if(!items.length)return '<span style="color:#A19F9D;font-size:12px;">No data.</span>'
  let html='<table class="desc-table">'
  for(const item of items){
    const isWarn=item.status==='warning'
    const sapLink=`<a href="https://me.sap.com/notes/${encodeURIComponent(item.sapNote)}" target="_blank" class="sap-note">SAP Note ${item.sapNote}</a>`
    let extra=''
    if(item._infoText){
      // always show the descriptive text inline (not just as tooltip)
      extra=`<div style="margin-top:4px;color:#605E5C;font-size:11px;line-height:1.5;">${escHtml(item._infoText)}</div>`
    } else if(item.warning){
      extra=`<span title="${escHtml(item.warning)}" style="cursor:help;margin-left:4px;">⚠️</span>`
    }
    html+=`<tr${isWarn?' class="param-row-warn"':''}>
      <td><code style="font-size:11px;${isWarn?'color:#D46B08;':''}">${escHtml(item.label)}</code></td>
      <td>
        <span class="mono" style="${isWarn?'color:#D46B08;':''}">${escHtml(item.currentValue)}</span>
        <span style="color:#A19F9D;margin:0 6px;">→</span>
        <span style="color:#605E5C;font-size:11px;">${escHtml(item.expectedValue)}</span>
        ${sapLink}
        ${extra}
      </td>
    </tr>`
  }
  return html+'</table>'
}

function renderServicesCard(services){
  if(!services.length)return '<div class="card"><div class="card-title">⚙️ Services</div><div class="card-body"><span style="color:#A19F9D;">No active services.</span></div></div>'
  let html=`<div class="card"><div class="card-title">⚙️ Services</div><div class="card-body"><table class="data-table"><thead><tr><th>Service</th><th>Port</th><th>Database</th></tr></thead><tbody>`
  for(const s of services)html+=`<tr><td>${escHtml(s.name)}</td><td><code>${escHtml(String(s.port))}</code></td><td>${escHtml(s.database||'-')}</td></tr>`
  return html+'</tbody></table></div></div>'
}

function renderHostPanel(host,panelId){
  const tcp=checkTcpIpParameters(host.networkMetadata),kern=checkKernelParameters(host.machineMetadata)
  let html=`<div class="btns-row"><button class="btn-sm" onclick="expandAll('${panelId}')">Expand All</button><button class="btn-sm" onclick="collapseAll('${panelId}')">Collapse All</button></div>`
  html+=renderServicesCard(host.services)
  let machBody='';const kernWarn=kern.some(c=>c.warning);const memSwap=host.machineMetadata['mem_swap'];const memWarn=!!(memSwap&&extractRawBytes(memSwap)>SWAP_WARN)
  for(let gi=0;gi<MACHINE_GROUPS.length;gi++){const g=MACHINE_GROUPS[gi];const rows=renderMetaGroup(host.machineMetadata,g);if(!rows.length)continue;let grpHdr=escHtml(g.title);if(g.title==='Operating System')grpHdr+=` <a href="https://me.sap.com/notes/2235581" target="_blank" class="sap-note" onclick="event.stopPropagation()">SAP Note 2235581</a>`;if(g.title==='Memory'&&memWarn)grpHdr+=' ⚠️';machBody+=renderCollapsePanel(`${panelId}-mach-${gi}`,grpHdr,renderDescTable(rows));if(g.title==='Operating System'){const kernHdr=`Kernel Parameters <a href="https://me.sap.com/notes/2131662" target="_blank" class="sap-note" onclick="event.stopPropagation()">SAP Note 2131662</a>${kernWarn?' ⚠️':''}`;machBody+=renderCollapsePanel(`${panelId}-kern`,kernHdr,renderParamChecks(kern))}}
  html+=`<div class="card"><div class="card-title">🖥️ Machine</div><div class="card-body">${machBody||'<span style="color:#A19F9D;">No data.</span>'}</div></div>`
  let netBody='';const tcpWarn=tcp.some(c=>c.warning)
  for(let gi=0;gi<NETWORK_GROUPS.length;gi++){const g=NETWORK_GROUPS[gi];const rows=renderMetaGroup(host.networkMetadata,g);if(!rows.length)continue;netBody+=renderCollapsePanel(`${panelId}-net-${gi}`,escHtml(g.title),renderDescTable(rows));if(g.title==='Host Network'){const tcpHdr=`TCP/IP Parameters <a href="https://me.sap.com/notes/2382421" target="_blank" class="sap-note" onclick="event.stopPropagation()">SAP Note 2382421</a>${tcpWarn?' ⚠️':''}`;netBody+=renderCollapsePanel(`${panelId}-tcp`,tcpHdr,renderParamChecks(tcp))}}
  html+=`<div class="card"><div class="card-title">📡 Network</div><div class="card-body">${netBody||'<span style="color:#A19F9D;">No data.</span>'}</div></div>`
  return html
}

function renderDashboard(data){
  const hostVersions=data.hosts.map(h=>({host:h.name,v:h.machineMetadata['build_version']||''})).filter(h=>h.v)
  const hostOS=data.hosts.map(h=>({host:h.name,v:h.machineMetadata['os_name']||''})).filter(h=>h.v)
  const hostKernel=data.hosts.map(h=>({host:h.name,v:h.machineMetadata['os_kernel_version']||''})).filter(h=>h.v)
  const hostInst=data.hosts.map(h=>({host:h.name,v:h.machineMetadata['sapsystem']||''})).filter(h=>h.v)
  const uniqueVers=[...new Set(hostVersions.map(h=>h.v))];const mixed=uniqueVers.length>1
  const uniqueOS=[...new Set(hostOS.map(h=>h.v))];const mixedOS=uniqueOS.length>1
  const uniqueKernel=[...new Set(hostKernel.map(h=>h.v))];const mixedKernel=uniqueKernel.length>1
  const uniqueInst=[...new Set(hostInst.map(h=>h.v))];const mixedInst=uniqueInst.length>1
  const sysRows=[]
  sysRows.push(['System SID',data.systemSID?tag('tag-blue',data.systemSID):'<span style="color:#A19F9D;">-</span>'])
  sysRows.push(['Instance',mixedInst?tag('tag-warn','Mixed — see below'):escHtml(uniqueInst[0]||'-')])
  sysRows.push(['HANA Version',mixed?tag('tag-warn','Mixed — see below'):escHtml(uniqueVers[0]||data.hanaVersion||'-')])
  sysRows.push(['OS',mixedOS?tag('tag-warn','Mixed — see below'):escHtml(uniqueOS[0]||'-')])
  sysRows.push(['Kernel Version',mixedKernel?tag('tag-warn','Mixed — see below'):escHtml(uniqueKernel[0]||'-')])
  sysRows.push(['Active Master',data.activeMaster?tag('tag-green',data.activeMaster):'<span style="color:#A19F9D;">-</span>'])
  sysRows.push(['Tenants',data.tenants.map(t=>tag('tag-purple',t)).join(' ')||'<span style="color:#A19F9D;">-</span>'])
  const bct=data.backupCatalogTypes||{},allDbs=['SYSTEMDB',...data.tenants]
  sysRows.push(['Last Backup Type',allDbs.map(db=>`${tag('tag-purple',db)} <span class="mono" style="margin-right:10px;">${escHtml(bct[db]||'-')}</span>`).join('')])
  let html=`<div class="card"><div class="card-title">📊 System Information</div><div class="card-body"><table class="desc-table">`
  for(const[l,v]of sysRows)html+=`<tr><td>${escHtml(l)}</td><td>${v}</td></tr>`
  html+='</table></div></div>'

  if(data.hosts.length>1){
    html+=`<div class="card"><div class="card-title">🔀 Multiple-Host / Scale-out</div><div class="card-body"><div class="data-table-wrap"><table class="data-table"><thead><tr>
      <th>Host</th><th>Host Active</th><th>Host Status</th><th>Storage Partition</th>
      <th>NameServer Config Role</th><th>NameServer Actual Role</th><th>IndexServer Config Role</th>
      <th>Host Config Roles</th><th>Host Actual Roles</th><th>Worker Config Groups</th><th>Worker Actual Groups</th>
    </tr></thead><tbody>`
    for(const h of data.hosts){
      const hm=h.hostMeta||{};const isAM=h.name===data.activeMaster
      const nsSvc=h.services.find(s=>s.name==='nameserver')
      const partition=hm['subpath']||hm['host_config_subpath']||'-'
      const allMasters=(data.allMasters||'').split(' ').map(m=>m.split(':')[0]).filter(Boolean)
      const masterIdx=allMasters.indexOf(h.name)
      const isMasterHost=isAM||masterIdx>=0
      const masterNum=isAM?1:(masterIdx>=0?masterIdx+1:null)
      const nsConfigRole=isMasterHost?`master ${masterNum}`:'slave'
      const nsActualRole=isAM?'master':'slave'
      const ixConfigRole=hm['host_config_roles']||'-'
      const masterStyle=isAM?'color:#0078D4;font-weight:600;':''
      html+=`<tr>
        <td>${tag(isAM?'tag-green':'tag-cyan',h.name)}</td>
        <td><span class="badge-success">${escHtml(nsSvc?'yes':'-')}</span></td>
        <td><span class="badge-success">ok</span></td>
        <td><span class="mono">${escHtml(partition)}</span></td>
        <td><span class="mono" style="${masterStyle}">${escHtml(nsConfigRole)}</span></td>
        <td><span class="mono" style="${masterStyle}">${escHtml(nsActualRole)}</span></td>
        <td><span class="mono">${escHtml(ixConfigRole)}</span></td>
        <td><span class="mono">${escHtml(hm['host_config_roles']||'-')}</span></td>
        <td><span class="mono">${escHtml(hm['host_actual_roles']||'-')}</span></td>
        <td><span class="mono">${escHtml(hm['worker_config_groups']||'-')}</span></td>
        <td><span class="mono">${escHtml(hm['worker_actual_groups']||'-')}</span></td>
      </tr>`
    }
    html+='</tbody></table></div></div></div>'
  }

  if(data.replicationRows.length){
    const modes=[...new Set(data.replicationRows.map(r=>r.replicationMode))].join(' / ')
    html+=`<div class="card"><div class="card-title"><span class="badge-proc"></span>System Replication <span class="tag tag-cyan" style="margin-left:6px;">${escHtml(modes)}</span></div><div class="card-body"><div class="data-table-wrap"><table class="data-table"><thead><tr><th>Database</th><th>Primary Host</th><th>Port</th><th>Service</th><th>Vol.</th><th>Site ID</th><th>Site Name</th><th>Secondary Host</th><th>Sec. Site</th><th>Replication Mode</th><th>Operation Mode</th><th>Status</th><th>Fully Synced</th></tr></thead><tbody>`
    for(const r of data.replicationRows){const modeTag=r.replicationMode==='SYNC'?tag('tag-green',r.replicationMode):r.replicationMode==='ASYNC'?tag('tag-cyan',r.replicationMode):r.replicationMode==='SYNCMEM'?tag('tag-purple',r.replicationMode):tag('tag-orange',r.replicationMode);const opmodeVal=r.operationMode?`<span class="mono">${escHtml(r.operationMode)}</span>`:'<span style="color:#A19F9D;">-</span>';const statusBadge=r.replicationStatus==='ACTIVE'?`<span class="badge-success">${escHtml(r.replicationStatus)}</span>`:`<span class="badge-warning">${escHtml(r.replicationStatus)}</span>`;const syncBadge=r.fullySynced?'<span class="badge-success">Yes</span>':'<span class="badge-warning">No</span>';html+=`<tr><td>${tag('tag-purple',r.database)}</td><td>${escHtml(r.primaryHost)}</td><td><code>${r.primaryPort}</code></td><td>${escHtml(r.serviceName)}</td><td>${escHtml(r.volumeId)}</td><td>${r.primarySiteId}</td><td>${escHtml(r.primarySiteName)}</td><td>${escHtml(r.secondaryHost)}</td><td>${r.secondarySiteId}: ${escHtml(r.secondarySiteName)}</td><td>${modeTag}</td><td>${opmodeVal}</td><td>${statusBadge}</td><td>${syncBadge}</td></tr>`}
    html+='</tbody></table></div>'
    // info note when topology contains ~dc_topologies (multi-site perspective blocks)
    const hasDcTopo=(data.replicationRowsMain&&data.replicationRowsMain.length<data.replicationRows.length)
    if(hasDcTopo){
      const totalRows=data.replicationRows.length
      const mainRows=data.replicationRowsMain.length
      const extraRows=totalRows-mainRows
      // collect unique sites from all rows
      const siteNames={}
      for(const r of data.replicationRows){siteNames[r.primarySiteId]=r.primarySiteName;siteNames[r.secondarySiteId]=r.secondarySiteName}
      const siteList=Object.entries(siteNames).sort((a,b)=>parseInt(a[0])-parseInt(b[0])).map(([id,name])=>`Site ${id}: ${name}`).join(', ')
      // primary site = the one with inDeg 0 in the main block
      const mainEdges={}
      for(const r of data.replicationRowsMain){const k=`${r.primarySiteId}->${r.secondarySiteId}`;if(!mainEdges[k])mainEdges[k]={from:r.primarySiteId,to:r.secondarySiteId}}
      const inDeg={}
      for(const r of data.replicationRowsMain){if(inDeg[r.primarySiteId]===undefined)inDeg[r.primarySiteId]=0;if(inDeg[r.secondarySiteId]===undefined)inDeg[r.secondarySiteId]=0}
      for(const e of Object.values(mainEdges))inDeg[e.to]++
      const primarySiteId=Object.keys(inDeg).find(id=>inDeg[id]===0)
      const primarySiteName=primarySiteId?siteNames[primarySiteId]:'unknown'

      // detect conflicting edges (takeover scenario): any sub-block edge that is reverse of a main-block edge
      const mainEdgeKeys=new Set(Object.keys(mainEdges))
      const allEdgeKeys=new Set()
      for(const r of data.replicationRows)allEdgeKeys.add(`${r.primarySiteId}->${r.secondarySiteId}`)
      const hasConflict=[...allEdgeKeys].some(k=>{const[a,b]=k.split('->');return mainEdgeKeys.has(`${b}->${a}`)})

      const conflictNote=hasConflict
        ?`<br><strong>⚠️ Conflicting edge directions detected:</strong> One or more sub-topology blocks contain <strong>reverse mappings</strong> (e.g. Site 2→1 while the main block shows 1→2). This typically occurs after a <strong>takeover</strong>, where each site reports a different "who is primary" perspective. Combined, these create bidirectional edges (cycles) in the graph — the BFS layout algorithm cannot determine a root site, which is why the canvas would render empty without this workaround.`
        :`<br>The sub-topology blocks show consistent mapping directions (no conflicting edges detected) — likely a secondary site reporting the same perspective as the primary.`

      html+=`<div style="margin-top:6px;padding:8px 12px;background:#FFF4CE;border:1px solid #FFD335;border-radius:2px;font-size:11px;color:#7A4F00;line-height:1.7;">
        <strong>ℹ️ Multi-site topology detected (~dc_topologies)</strong><br>
        This topology.txt was collected from a system with multiple HSR sites and contains <strong>${Object.keys(siteNames).length} site perspectives</strong> embedded as <code>~dc_topologies</code> sub-blocks.<br>
        <strong>Sites detected:</strong> ${escHtml(siteList)}<br>
        <strong>Replication table:</strong> Shows <strong>all ${totalRows} rows</strong> from all site perspectives (including ${extraRows} rows from sub-topology blocks).<br>
        <strong>Replication Visual Overview:</strong> Uses only the <strong>${mainRows} rows from the primary site perspective</strong> (Site ${primarySiteId}: ${escHtml(primarySiteName)}) to avoid rendering cycles caused by bidirectional edges from competing site views.
        ${conflictNote}
      </div>`
    }
    html+='</div></div>'
    html+=`<div class="card"><div class="card-title">🗺️ Replication Visual Overview</div><div class="card-body" style="padding:0;position:relative;"><canvas id="topo-canvas" style="width:100%;display:block;"></canvas><div id="topo-overlays" style="position:absolute;top:0;left:0;pointer-events:none;"></div></div></div>`
  }

  const allWarnings=[]
  for(const h of data.hosts){
    const tcpW=checkTcpIpParameters(h.networkMetadata).filter(c=>c.warning)
    const kernW=checkKernelParameters(h.machineMetadata).filter(c=>c.warning)
    const swap=h.machineMetadata['mem_swap']
    if(swap&&extractRawBytes(swap)>SWAP_WARN){const b=extractRawBytes(swap);allWarnings.push({host:h.name,param:'Swap Space',warning:`Swap of ${(b/(1024**3)).toFixed(1)} GB exceeds recommended 2 GB.`,sapNote:'2779331'})}
    for(const w of[...tcpW,...kernW])allWarnings.push({host:h.name,param:w.label,warning:w.warning,sapNote:w.sapNote})
  }
  if(allWarnings.length){html+=`<div class="card warn-card" style="border-color:#FAAD14;"><div class="card-title" style="color:#AD6800;">⚠️ SAP Note Compliance Warnings <span class="tag tag-warn">${allWarnings.length}</span></div><div class="card-body"><div class="data-table-wrap"><table class="data-table"><thead><tr><th>Host</th><th>Parameter</th><th>Warning</th><th>SAP Note</th></tr></thead><tbody>`;for(const w of allWarnings)html+=`<tr><td>${tag('tag-cyan',w.host)}</td><td><code style="font-size:11px;">${escHtml(w.param)}</code></td><td style="color:#AD6800;font-size:11px;">${escHtml(w.warning)}</td><td><a href="https://me.sap.com/notes/${encodeURIComponent(w.sapNote)}" target="_blank" style="font-size:11px;">${escHtml(w.sapNote)}</a></td></tr>`;html+='</tbody></table></div></div></div>'}

  if(mixed&&hostVersions.length){
    html+=`<div class="card"><div class="card-title">HANA Version per Host ${tag('tag-warn','Mixed versions detected')}</div><div class="card-body"><table class="data-table"><thead><tr><th>Host</th><th>HANA Version</th></tr></thead><tbody>`
    for(const h of hostVersions){const isOther=h.v!==uniqueVers[0];html+=`<tr><td>${tag(h.host===data.activeMaster?'tag-green':'tag-cyan',h.host)}</td><td><span class="mono" style="${isOther?'color:#D46B08;font-weight:600;':''}">${escHtml(h.v)}</span></td></tr>`}
    html+='</tbody></table></div></div>'
  }
  if(mixedOS&&hostOS.length){
    html+=`<div class="card"><div class="card-title">OS per Host ${tag('tag-warn','Mixed OS detected')}</div><div class="card-body"><table class="data-table"><thead><tr><th>Host</th><th>OS</th></tr></thead><tbody>`
    for(const h of hostOS){const isOther=h.v!==uniqueOS[0];html+=`<tr><td>${tag('tag-cyan',h.host)}</td><td><span class="mono" style="${isOther?'color:#D46B08;font-weight:600;':''}">${escHtml(h.v)}</span></td></tr>`}
    html+='</tbody></table></div></div>'
  }
  if(mixedKernel&&hostKernel.length){
    html+=`<div class="card"><div class="card-title">Kernel Version per Host ${tag('tag-warn','Mixed kernel versions detected')}</div><div class="card-body"><table class="data-table"><thead><tr><th>Host</th><th>Kernel Version</th></tr></thead><tbody>`
    for(const h of hostKernel){const isOther=h.v!==uniqueKernel[0];html+=`<tr><td>${tag('tag-cyan',h.host)}</td><td><span class="mono" style="${isOther?'color:#D46B08;font-weight:600;':''}">${escHtml(h.v)}</span></td></tr>`}
    html+='</tbody></table></div></div>'
  }
  if(mixedInst&&hostInst.length){
    html+=`<div class="card"><div class="card-title">Instance per Host ${tag('tag-warn','Mixed instances detected')}</div><div class="card-body"><table class="data-table"><thead><tr><th>Host</th><th>Instance</th></tr></thead><tbody>`
    for(const h of hostInst){const isOther=h.v!==uniqueInst[0];html+=`<tr><td>${tag('tag-cyan',h.host)}</td><td><span class="mono" style="${isOther?'color:#D46B08;font-weight:600;':''}">${escHtml(h.v)}</span></td></tr>`}
    html+='</tbody></table></div></div>'
  }
  return html
}

function renderTreeNode(node,depth){const hasChildren=node.children&&node.children.length>0;const id='tn-'+node.key;return `<div class="tree-node" id="${id}"><div class="tree-node-label" onclick="toggleTree('${id}')" style="padding-left:${depth*14}px"><span class="tree-toggle">${hasChildren?'&#9654;':''}</span><span class="tree-text">${escHtml(node.title)}</span></div>${hasChildren?`<div class="tree-children collapsed">${node.children.map(c=>renderTreeNode(c,depth+1)).join('')}</div>`:''}</div>`}
function toggleTree(id){const el=document.getElementById(id);if(!el)return;const ch=el.querySelector(':scope > .tree-children');if(!ch)return;ch.classList.toggle('collapsed');const arrow=el.querySelector(':scope > .tree-node-label .tree-toggle');if(arrow)arrow.style.transform=ch.classList.contains('collapsed')?'':'rotate(90deg)'}
function applyTreeSearch(text){const lower=text.toLowerCase().trim();document.querySelectorAll('#rawTree .tree-node').forEach(node=>{const lbl=node.querySelector(':scope > .tree-node-label .tree-text');if(!lbl)return;if(!lbl.getAttribute('data-orig'))lbl.setAttribute('data-orig',lbl.textContent);lbl.innerHTML=escHtml(lbl.getAttribute('data-orig'))});if(!lower){document.querySelectorAll('#rawTree .tree-node').forEach(n=>n.style.display='');document.querySelectorAll('#rawTree .tree-children').forEach(c=>c.classList.add('collapsed'));return}const matchSet=new Set();document.querySelectorAll('#rawTree .tree-node').forEach(node=>{const lbl=node.querySelector(':scope > .tree-node-label .tree-text');if(!lbl)return;const orig=lbl.getAttribute('data-orig')||'';if(orig.toLowerCase().includes(lower))matchSet.add(node.id)});const visibleSet=new Set(matchSet);matchSet.forEach(id=>{let el=document.getElementById(id);while(el){el=el.parentElement?.closest('.tree-node');if(el)visibleSet.add(el.id)}});document.querySelectorAll('#rawTree .tree-node').forEach(node=>{if(!visibleSet.has(node.id)){node.style.display='none';return}node.style.display='';const ch=node.querySelector(':scope > .tree-children');if(ch)ch.classList.remove('collapsed');const lbl=node.querySelector(':scope > .tree-node-label .tree-text');if(lbl&&matchSet.has(node.id)){const orig=lbl.getAttribute('data-orig')||'';const idx=orig.toLowerCase().indexOf(lower);if(idx>=0)lbl.innerHTML=escHtml(orig.substring(0,idx))+`<mark class="hl">${escHtml(orig.substring(idx,idx+lower.length))}</mark>`+escHtml(orig.substring(idx+lower.length))}})}

function toggleCollapse(id){const el=document.getElementById(id);if(el)el.classList.toggle('open')}

function switchNsPort(cid,port){
  const tabsEl=document.getElementById(cid+'-tabs')
  if(tabsEl) tabsEl.querySelectorAll('button[data-port]').forEach(b=>{
    const a=b.dataset.port===port
    b.style.color=a?'#0078D4':'#605E5C';b.style.borderBottom=a?'2px solid #0078D4':'2px solid transparent'
    b.style.fontWeight=a?'600':'normal';b.style.background=a?'#EFF6FC':'transparent'
  })
  const contentEl=document.getElementById(cid+'-content')
  if(!contentEl)return
  const d=(window._nsData||{})[cid];if(!d)return

  // init page offset per port
  if(!d._portOffset)d._portOffset={}
  if(d._portOffset[port]===undefined)d._portOffset[port]=0  // 0 = latest

  renderNsPortContent(cid,port)
}

function nsPageRows(cid,port){
  const d=window._nsData[cid];if(!d)return[]
  const all=d._allByPort[port]||[];const PAGE=500
  const offset=d._portOffset[port]||0
  const end=all.length-offset
  const start=Math.max(0,end-PAGE)
  return all.slice(start,end)
}

function renderNsPortContent(cid,port){
  const d=window._nsData[cid];if(!d)return
  const contentEl=document.getElementById(cid+'-content');if(!contentEl)return
  const all=d._allByPort[port]||[];const PAGE=500
  const offset=d._portOffset[port]||0
  const end=all.length-offset;const start=Math.max(0,end-PAGE)
  const rows=all.slice(start,end)
  const total=all.length
  const headers=d.headers,iHost=d.iHost,iPort=d.iPort,iTime=d.iTime
  const dispHeaders=headers.map(h=>h.replace(/\s*\[.*?\]/,'').trim())
  const innerId=cid+'-'+port.replace(/[^a-z0-9]/gi,'-')

  function fmtVal(v){if(v===null||v===undefined)return '';const n=parseFloat(v);return isNaN(n)?String(v):n.toLocaleString()}
  function fmtTime(ts){if(ts===null||ts===undefined)return '-';const n=parseFloat(ts);if(isNaN(n)||n<=0)return '-';return new Date(n*1000).toLocaleString()}

  const canPrev=end>PAGE;const canNext=offset>0
  const fromRow=start+1;const toRow=end

  let html=`
  <div style="display:flex;align-items:center;gap:8px;padding:6px 12px;font-size:11px;color:#605E5C;border-bottom:1px solid #EDEBE9;background:#F8F8F7;flex-wrap:wrap;">
    <span>Rows <strong>${fromRow.toLocaleString()}–${toRow.toLocaleString()}</strong> of <strong>${total.toLocaleString()}</strong></span>
    <button class="btn-sm" ${canPrev?'':'disabled style="opacity:0.4;cursor:default;"'} onclick="nsPagePrev('${cid}','${port}')">◀ Previous 500</button>
    <button class="btn-sm" ${canNext?'':'disabled style="opacity:0.4;cursor:default;"'} onclick="nsPageNext('${cid}','${port}')">Next 500 ▶</button>
  </div>
  <div id="${innerId}-itabs" style="display:flex;border-bottom:1px solid #EDEBE9;background:#fff;padding:0 12px;">
    <button data-inner="chart-cpu"  onclick="switchNsInner('${innerId}','chart-cpu')"  style="display:inline-flex;align-items:center;height:30px;padding:0 12px;border:none;border-bottom:2px solid transparent;background:transparent;font-family:inherit;font-size:11px;color:#605E5C;cursor:pointer;">📈 Chart - CPU</button>
    <button data-inner="chart-mem"  onclick="switchNsInner('${innerId}','chart-mem')"  style="display:inline-flex;align-items:center;height:30px;padding:0 12px;border:none;border-bottom:2px solid transparent;background:transparent;font-family:inherit;font-size:11px;color:#605E5C;cursor:pointer;">📈 Chart - Memory</button>
    <button data-inner="chart-sql"  onclick="switchNsInner('${innerId}','chart-sql')"  style="display:inline-flex;align-items:center;height:30px;padding:0 12px;border:none;border-bottom:2px solid transparent;background:transparent;font-family:inherit;font-size:11px;color:#605E5C;cursor:pointer;">📈 Chart - SQL Statements</button>
    <button data-inner="table"      onclick="switchNsInner('${innerId}','table')"      style="display:inline-flex;align-items:center;height:30px;padding:0 12px;border:none;border-bottom:2px solid transparent;background:transparent;font-family:inherit;font-size:11px;color:#605E5C;cursor:pointer;">📋 Table</button>
  </div>
  <!-- shared time controls (used by all chart tabs) -->
  <div id="${innerId}-timecontrols" style="display:none;padding:8px 8px 0 8px;">
    <div style="display:flex;align-items:center;gap:10px;font-size:11px;color:#605E5C;margin-bottom:4px;flex-wrap:wrap;">
      <span>Window:</span>
      <select id="${innerId}-winsel" onchange="redrawNsChart('${innerId}','${cid}')" style="height:24px;padding:0 6px;border:1px solid #EDEBE9;border-radius:2px;font-family:inherit;font-size:11px;">
        <option value="1800">30 min</option>
        <option value="3600" selected>1 hour</option>
        <option value="5400">1.5 hours</option>
        <option value="7200">2 hours</option>
      </select>
      <input type="range" id="${innerId}-slider" min="0" max="100" value="100" style="width:280px;vertical-align:middle;" oninput="redrawNsChart('${innerId}','${cid}')">
      <strong id="${innerId}-win-label" style="font-size:11px;color:#323130;"></strong>
    </div>
  </div>
  <div id="${innerId}-chart-cpu" style="display:none;padding:0 8px 8px 8px;">
    <canvas id="${innerId}-canvas-cpu" style="width:100%;height:220px;display:block;"></canvas>
    <div style="font-size:12px;color:#605E5C;margin-top:4px;">
      <span style="color:#0078D4;font-size:14px;">━</span> indexserverCpu &nbsp;&nbsp;
      <span style="color:#D46B08;font-size:14px;">━</span> indexserverCpuSys
    </div>
  </div>
  <div id="${innerId}-chart-mem" style="display:none;padding:0 8px 8px 8px;">
    <canvas id="${innerId}-canvas-mem" style="width:100%;height:220px;display:block;"></canvas>
    <div style="font-size:12px;color:#605E5C;margin-top:4px;">
      <span style="color:#389E0D;font-size:14px;">━</span> indexserverMemUsed &nbsp;&nbsp;
      <span style="color:#A19F9D;font-size:14px;">━</span> indexserverMemLimit
    </div>
  </div>
  <div id="${innerId}-chart-sql" style="display:none;padding:0 8px 8px 8px;">
    <canvas id="${innerId}-canvas-sql" style="width:100%;height:220px;display:block;"></canvas>
    <div style="font-size:12px;color:#605E5C;margin-top:4px;">
      <span style="color:#722ED1;font-size:14px;">━</span> sqlStatements
    </div>
  </div>
  <div id="${innerId}-table" style="display:none;overflow-x:auto;max-height:calc(100vh - 340px);overflow-y:auto;">
    <table class="data-table" style="white-space:nowrap;width:auto;min-width:100%;">
    <thead style="position:sticky;top:0;z-index:5;"><tr><th>Time</th>`
  for(let i=0;i<headers.length;i++){if(i===iHost||i===iPort||i===iTime)continue;html+=`<th title="${escHtml(headers[i])}">${escHtml(dispHeaders[i])}</th>`}
  html+=`</tr></thead><tbody>`
  for(const r of rows){
    html+=`<tr><td><span class="mono" style="font-size:11px;">${escHtml(fmtTime(r.time))}</span></td>`
    for(let i=0;i<headers.length;i++){if(i===iHost||i===iPort||i===iTime)continue;html+=`<td><span class="mono">${escHtml(fmtVal(r.row[i]))}</span></td>`}
    html+=`</tr>`
  }
  html+=`</tbody></table></div>`
  contentEl.innerHTML=html

  // store current rows for chart — keyed by innerId (not port) to avoid cross-host collision
  window._nsData[cid]._portRows[innerId]=rows

  // restore previously active chart tab, default to chart-cpu
  const activeTab=(d._activeTab&&d._activeTab[port])||'chart-cpu'
  switchNsInner(innerId,activeTab)
}

function nsPagePrev(cid,port){
  const d=window._nsData[cid];if(!d)return
  const all=d._allByPort[port]||[];const PAGE=500
  const offset=d._portOffset[port]||0
  const end=all.length-offset;const newEnd=Math.max(PAGE,end-PAGE)
  d._portOffset[port]=all.length-newEnd
  renderNsPortContent(cid,port)
}

function nsPageNext(cid,port){
  const d=window._nsData[cid];if(!d)return
  if(!d._portOffset)d._portOffset={}
  d._portOffset[port]=Math.max(0,(d._portOffset[port]||0)-500)
  renderNsPortContent(cid,port)
}

function switchNsInner(innerId,tab){
  // persist active tab per port so paging restores it
  for(const cid of Object.keys(window._nsData||{})){
    const d=window._nsData[cid];if(!d._portRows)continue
    if(d._portRows[innerId]){
      if(!d._activeTab)d._activeTab={}
      // derive port from innerId: innerId = cid + '-' + port-safe
      for(const p of Object.keys(d._allByPort)){
        if(cid+'-'+p.replace(/[^a-z0-9]/gi,'-')===innerId){d._activeTab[p]=tab;break}
      }
      break
    }
  }
  const itabs=document.getElementById(innerId+'-itabs')
  if(itabs) itabs.querySelectorAll('button[data-inner]').forEach(b=>{
    const a=b.dataset.inner===tab
    b.style.color=a?'#0078D4':'#605E5C';b.style.borderBottom=a?'2px solid #0078D4':'2px solid transparent'
    b.style.fontWeight=a?'600':'normal';b.style.background=a?'#EFF6FC':'transparent'
  })
  const isChart=tab.startsWith('chart-')
  const timeControls=document.getElementById(innerId+'-timecontrols')
  if(timeControls)timeControls.style.display=isChart?'block':'none'
  // hide all chart canvases and table
  for(const t of['chart-cpu','chart-mem','chart-sql','table']){
    const el=document.getElementById(innerId+'-'+t)
    if(el)el.style.display='none'
  }
  const target=document.getElementById(innerId+'-'+tab)
  if(target)target.style.display='block'
  if(isChart) requestAnimationFrame(()=>{
    for(const cid of Object.keys(window._nsData||{})){
      const d=window._nsData[cid];if(!d._portRows)continue
      if(d._portRows[innerId]){drawNsChart(innerId,cid,tab);return}
    }
  })
}

function redrawNsChart(innerId,cid){
  // find which chart tab is currently visible and redraw it
  for(const t of['chart-cpu','chart-mem','chart-sql']){
    const el=document.getElementById(innerId+'-'+t)
    if(el&&el.style.display!=='none'){drawNsChart(innerId,cid,t);return}
  }
}

function drawNsChart(innerId,cid,chartType){
  if(!chartType)chartType='chart-cpu'
  const canvasId=innerId+'-canvas-'+chartType.replace('chart-','')
  const canvas=document.getElementById(canvasId);if(!canvas)return
  const d=(window._nsData||{})[cid];if(!d)return
  const rows=d._portRows[innerId];if(!rows||!rows.length)return

  // define series per chart type
  const SERIES={
    'chart-cpu':[
      {col:'indexserverCpu',    color:'#0078D4', label:'indexserverCpu'},
      {col:'indexserverCpuSys', color:'#D46B08', label:'indexserverCpuSys'},
    ],
    'chart-mem':[
      {col:'indexserverMemUsed',  color:'#389E0D', label:'indexserverMemUsed'},
      {col:'indexserverMemLimit', color:'#A19F9D', label:'indexserverMemLimit'},
    ],
    'chart-sql':[
      {col:'sqlStatements', color:'#722ED1', label:'sqlStatements'},
    ],
  }
  const series=SERIES[chartType]||SERIES['chart-cpu']
  const colIndices=series.map(s=>({...s,idx:d.COL[s.col]??-1})).filter(s=>s.idx>=0)
  if(!colIndices.length)return

  const isMem=chartType==='chart-mem'

  const selEl=document.getElementById(innerId+'-winsel')
  const WINDOW_SECS=selEl?parseInt(selEl.value):3600
  const slider=document.getElementById(innerId+'-slider')
  const pct=slider?parseFloat(slider.value)/100:1

  const times=rows.map(r=>parseFloat(r.time)).filter(t=>!isNaN(t))
  if(!times.length)return
  const tMin=times[0],tMax=times[times.length-1]
  const tEnd=tMin+pct*(tMax-tMin)
  const tStart=Math.max(tMin,tEnd-WINDOW_SECS)
  const tEndC=Math.min(tMax,tStart+WINDOW_SECS)

  const lbl=document.getElementById(innerId+'-win-label')
  if(lbl) lbl.textContent=`${new Date(tStart*1000).toLocaleString()} – ${new Date(tEndC*1000).toLocaleString()}`

  const visible=rows.filter(r=>{const t=parseFloat(r.time);return t>=tStart&&t<=tEndC})
  if(!visible.length)return

  canvas.width=canvas.offsetWidth||800;canvas.height=220
  const W=canvas.width,H=canvas.height
  const PAD={top:16,right:20,bottom:30,left:isMem?72:46}
  const cw=W-PAD.left-PAD.right,ch=H-PAD.top-PAD.bottom
  const ctx=canvas.getContext('2d');ctx.clearRect(0,0,W,H)

  const allVals=colIndices.flatMap(s=>visible.map(r=>parseFloat(r.row[s.idx])).filter(v=>!isNaN(v)&&v>=0))
  if(!allVals.length)return
  const vMax=Math.max(...allVals,1),vMin=0
  const tx=t=>PAD.left+(t-tStart)/(tEndC-tStart)*cw
  const ty=v=>PAD.top+(1-(v-vMin)/(vMax-vMin))*ch

  function fmtYLabel(v){if(isMem){if(v>=1073741824)return(v/1073741824).toFixed(1)+'G';if(v>=1048576)return(v/1048576).toFixed(1)+'M';if(v>=1024)return(v/1024).toFixed(1)+'K';return v}return v.toFixed(v<10?1:0)}

  // grid + y-labels
  ctx.strokeStyle='#EDEBE9';ctx.lineWidth=1
  for(let i=0;i<=5;i++){
    const v=vMin+(vMax-vMin)*i/5,y=ty(v)
    ctx.beginPath();ctx.moveTo(PAD.left,y);ctx.lineTo(PAD.left+cw,y);ctx.stroke()
    ctx.fillStyle='#A19F9D';ctx.font='10px Segoe UI,sans-serif';ctx.textAlign='right';ctx.textBaseline='middle'
    ctx.fillText(fmtYLabel(v),PAD.left-4,y)
  }
  // x-labels
  ctx.fillStyle='#A19F9D';ctx.font='9px Segoe UI,sans-serif';ctx.textAlign='center';ctx.textBaseline='top'
  for(let i=0;i<=6;i++){
    const t=tStart+(tEndC-tStart)*i/6
    ctx.fillText(new Date(t*1000).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'}),tx(t),PAD.top+ch+4)
  }
  // lines
  for(const s of colIndices){
    ctx.strokeStyle=s.color;ctx.lineWidth=1.5;ctx.beginPath();let first=true
    for(const r of visible){
      const t=parseFloat(r.time),v=parseFloat(r.row[s.idx])
      if(isNaN(t)||isNaN(v)||v<0)continue
      first?ctx.moveTo(tx(t),ty(v)):ctx.lineTo(tx(t),ty(v));first=false
    }
    ctx.stroke()
  }
}

function expandAll(panelId){document.querySelectorAll(`[id^="${panelId}-"]`).forEach(el=>{if(el.classList.contains('collapse-panel'))el.classList.add('open')})}
function collapseAll(panelId){document.querySelectorAll(`[id^="${panelId}-"]`).forEach(el=>{if(el.classList.contains('collapse-panel'))el.classList.remove('open')})}

function renderVersionHistory(text){
  const lines=text.split('\n').map(l=>l.trim()).filter(l=>l)
  if(lines.length<2)return `<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>versionhistory.csv is empty or invalid.</span></div>`
  const headers=lines[0].split(';');const rows=lines.slice(1).map(l=>l.split(';'))
  let html=`<div class="card"><div class="card-title">📋 Version History <span style="font-weight:400;font-size:11px;color:#605E5C;">SYS/global/hdb/versionhistory.csv</span></div><div class="card-body"><div class="data-table-wrap"><table class="data-table"><thead><tr>`
  for(const h of headers)html+=`<th>${escHtml(h)}</th>`
  html+=`</tr></thead><tbody>`
  for(const row of rows){html+=`<tr>`;for(let i=0;i<headers.length;i++){const val=row[i]||'';if(headers[i]==='version')html+=`<td>${tag('tag-blue',val)}</td>`;else if(headers[i]==='branch')html+=`<td>${tag('tag-cyan',val)}</td>`;else html+=`<td><span class="mono">${escHtml(val)}</span></td>`}html+=`</tr>`}
  html+=`</tbody></table></div></div></div>`
  return html
}


function parseRefIni(text){
  // returns { sectionName -> { paramKey -> {shortDesc,fullDesc,type,unit,range,change,defaultValue} } }
  const result={}
  const lines=text.split('\n').map(l=>l.replace(/\r$/,''))
  let curSection=null
  let pendingMeta={shortDesc:[],fullDesc:[],type:'',unit:'',range:'',change:'',inFull:false}

  function resetMeta(){return{shortDesc:[],fullDesc:[],type:'',unit:'',range:'',change:'',inFull:false}}

  for(const line of lines){
    const t=line.trim()
    // section header
    if(t.startsWith('[')&&t.endsWith(']')){curSection=t.slice(1,-1);if(!result[curSection])result[curSection]={};pendingMeta=resetMeta();continue}
    // comment lines — parse meta tags
    if(t.startsWith('#')){
      const c=t.replace(/^#\s?/,'')
      if(c.startsWith('.short_desc')){pendingMeta.inFull=false;continue}
      if(c.startsWith('.full_desc')){pendingMeta.inFull=true;continue}
      if(c.startsWith('.type ')){pendingMeta.type=c.replace('.type ','').trim();pendingMeta.inFull=false;continue}
      if(c.startsWith('.unit ')){pendingMeta.unit=c.replace('.unit ','').trim();pendingMeta.inFull=false;continue}
      if(c.startsWith('.range ')){pendingMeta.range=c.replace('.range ','').trim();pendingMeta.inFull=false;continue}
      if(c.startsWith('.change ')){pendingMeta.change=c.replace('.change ','').trim();pendingMeta.inFull=false;continue}
      if(c.startsWith('.')){pendingMeta.inFull=false;continue}
      // accumulate short_desc (first non-tag line after #)
      if(!pendingMeta.inFull&&pendingMeta.shortDesc.length===0&&c.trim())pendingMeta.shortDesc.push(c.trim())
      // accumulate full_desc
      if(pendingMeta.inFull)pendingMeta.fullDesc.push(c)
      continue
    }
    // blank line resets full_desc accumulation but keeps meta until we hit a key=value
    if(!t){pendingMeta.inFull=false;continue}
    // key = value line (or key with no default value)
    const eq=t.indexOf('=')
    const key=eq!==-1?t.substring(0,eq).trim():t.trim()
    const defVal=eq!==-1?t.substring(eq+1).trim():''
    if(curSection&&key){
      // clean trailing empty lines from fullDesc
      while(pendingMeta.fullDesc.length&&!pendingMeta.fullDesc[pendingMeta.fullDesc.length-1].trim())pendingMeta.fullDesc.pop()
      result[curSection][key]={
        shortDesc:pendingMeta.shortDesc.join(' '),
        fullDesc:pendingMeta.fullDesc.join('\n').trim(),
        type:pendingMeta.type,
        unit:pendingMeta.unit,
        range:pendingMeta.range,
        change:pendingMeta.change,
        defaultValue:defVal
      }
      pendingMeta=resetMeta()
    }
  }
  return result
}

function renderIniFile(filename,text){
  const lines=text.split('\n').map(l=>l.replace(/\r$/,''))
  const ref=(configRefData[filename])||{}
  const hasAnyRef=Object.keys(ref).length>0

  // parse all sections first
  const sections=[]
  let curSection=null,curRows=[]
  for(const line of lines){
    const t=line.trim()
    if(!t||t.startsWith('#'))continue
    if(t.startsWith('[')&&t.endsWith(']')){
      if(curSection!==null)sections.push({name:curSection,rows:curRows})
      curSection=t.slice(1,-1);curRows=[]
    } else if(curSection!==null){
      const eq=t.indexOf('=')
      if(eq!==-1)curRows.push([t.substring(0,eq).trim(),t.substring(eq+1).trim()])
    }
  }
  if(curSection!==null)sections.push({name:curSection,rows:curRows})

  const refLabel=hasAnyRef
    ?'<span style="font-size:10px;font-weight:400;color:#389E0D;margin-left:6px;">✓ reference data available</span>'
    :'<span style="font-size:10px;font-weight:400;color:#A19F9D;margin-left:6px;">no reference data</span>'

  let html=`<div class="card" style="margin-bottom:18px;">
    <div class="card-title">📄 ${escHtml(filename)} ${refLabel}</div>
    <div class="card-body" style="padding:0;overflow-x:auto;">
    <table class="data-table" style="table-layout:auto;width:${hasAnyRef?'100%':'auto'};min-width:400px;">
    <colgroup>
      <col style="white-space:nowrap;">
      <col style="white-space:nowrap;">
      ${hasAnyRef?'<col style="white-space:nowrap;"><col style="width:70px;"><col style="width:70px;"><col style="width:90px;"><col style="width:70px;"><col>':''}
    </colgroup>
    <thead><tr>
      <th style="white-space:nowrap;">Parameter</th><th style="white-space:nowrap;">Value</th>
      ${hasAnyRef?'<th style="white-space:nowrap;">Default</th><th>Type</th><th>Unit</th><th>Range</th><th>Change</th><th>Description</th>':''}
    </tr></thead><tbody>`

  for(const sec of sections){
    // section header row
    html+=`<tr><td colspan="${hasAnyRef?8:2}" style="background:#EFF6FF;color:#0078D4;font-weight:600;font-size:11px;padding:5px 12px;border-bottom:1px solid #BAD7FF;">[${escHtml(sec.name)}]</td></tr>`
    for(const[k,v]of sec.rows){
      const m=ref[sec.name]?.[k]
      const isModified=m&&v.trim()!==m.defaultValue.trim()
      const valStyle=isModified?'color:#D46B08;font-weight:600;':''
      if(hasAnyRef){
        html+=`<tr>
          <td style="white-space:nowrap;"><span class="mono" style="font-weight:600;">${escHtml(k)}</span></td>
          <td style="white-space:nowrap;"><span class="mono" style="${valStyle}">${escHtml(v)}</span></td>
          <td style="white-space:nowrap;"><span class="mono" style="color:#A19F9D;">${escHtml(m?.defaultValue||'-')}</span></td>
          <td>${m?.type?`<span class="tag tag-blue" style="white-space:nowrap;">${escHtml(m.type)}</span>`:'-'}</td>
          <td>${m?.unit?`<span class="mono">${escHtml(m.unit)}</span>`:'-'}</td>
          <td><span class="mono">${escHtml(m?.range||'-')}</span></td>
          <td>${m?.change?`<span class="tag ${m.change==='online'?'tag-green':m.change==='offline'?'tag-orange':'tag-cyan'}" style="white-space:nowrap;">${escHtml(m.change)}</span>`:'-'}</td>
          <td style="font-size:11px;color:#605E5C;white-space:normal;min-width:200px;">${m?.shortDesc?`<strong>${escHtml(m.shortDesc)}</strong>`:''}${m?.fullDesc?`<br><span style="color:#A19F9D;white-space:pre-wrap;">${escHtml(m.fullDesc)}</span>`:''}</td>
        </tr>`
      } else {
        html+=`<tr>
          <td style="white-space:nowrap;"><span class="mono" style="font-weight:600;">${escHtml(k)}</span></td>
          <td style="white-space:nowrap;word-break:break-all;"><span class="mono" style="${valStyle}">${escHtml(v)}</span></td>
        </tr>`
      }
    }
  }
  html+=`</tbody></table></div></div>`
  return html
}

// ============================================================
// CANVAS
// ============================================================
function drawTopology(data){
  const canvas=document.getElementById('topo-canvas');if(!canvas)return
  canvas._topoData=data;canvas.width=canvas.offsetWidth||900;canvas.height=200
  const ctx=canvas.getContext('2d');ctx.clearRect(0,0,canvas.width,canvas.height)
  const rows=data.replicationRowsMain||data.replicationRows||[],hosts=data.hosts||[],hasHSR=rows.length>0
  const siteMap={}
  for(const r of rows){if(!siteMap[r.primarySiteId])siteMap[r.primarySiteId]={id:r.primarySiteId,name:r.primarySiteName,hosts:new Set()};if(!siteMap[r.secondarySiteId])siteMap[r.secondarySiteId]={id:r.secondarySiteId,name:r.secondarySiteName,hosts:new Set()};siteMap[r.primarySiteId].hosts.add(r.primaryHost);siteMap[r.secondarySiteId].hosts.add(r.secondaryHost)}
  if(!hasHSR&&hosts.length)siteMap[1]={id:1,name:data.systemSID||'PRIMARY',hosts:new Set(hosts.map(h=>h.name))}
  const sites=Object.values(siteMap).sort((a,b)=>a.id-b.id)
  const edgeMap={}
  for(const r of rows){const k=`${r.primarySiteId}->${r.secondarySiteId}`;if(!edgeMap[k])edgeMap[k]={from:r.primarySiteId,to:r.secondarySiteId,mode:r.replicationMode,opmode:r.operationMode||''}}
  const edges=Object.values(edgeMap)
  const W=canvas.width,PAD=40,COL_GAP=110,ROW_GAP=30,HOST_W=110,HOST_H=60,SITE_PAD=16,SITE_TITLE_H=28
  function siteBoxSize(site){const n=site.hosts.size||1,cols2=Math.ceil(Math.sqrt(n)),rows2=Math.ceil(n/cols2);return{w:cols2*(HOST_W+10)+SITE_PAD*2-10,h:rows2*(HOST_H+10)+SITE_PAD*2+SITE_TITLE_H-10}}
  const inDeg={};for(const s of sites)inDeg[s.id]=0;for(const e of edges)inDeg[e.to]++
  const roots=sites.filter(s=>inDeg[s.id]===0)
  const colLevel={};for(const s of sites)colLevel[s.id]=0
  const bfsQ=[...(roots.length?roots:[sites[0]]).map(s=>s.id)],bfsVis=new Set(bfsQ)
  while(bfsQ.length){const id=bfsQ.shift();for(const e of edges){if(e.from!==id)continue;colLevel[e.to]=Math.max(colLevel[e.to]||0,colLevel[id]+1);if(!bfsVis.has(e.to)){bfsVis.add(e.to);bfsQ.push(e.to)}}}
  const maxCol=Math.max(...sites.map(s=>colLevel[s.id]))
  const columns=[];for(let c=0;c<=maxCol;c++)columns.push(sites.filter(s=>colLevel[s.id]===c).sort((a,b)=>a.id-b.id))
  const colWidths=columns.map(col=>Math.max(...col.map(s=>siteBoxSize(s).w)))
  const colHeights=columns.map(col=>col.reduce((a,s)=>a+siteBoxSize(s).h+ROW_GAP,-ROW_GAP))
  const maxColH=Math.max(...colHeights)
  canvas.height=Math.max(maxColH+PAD*2+50,180);ctx.clearRect(0,0,canvas.width,canvas.height)
  const totalW=colWidths.reduce((a,w)=>a+w+COL_GAP,-COL_GAP),startX=Math.max(PAD,(W-totalW)/2)
  const posMap={};let cx=startX
  for(let c=0;c<=maxCol;c++){const col=columns[c],colH=colHeights[c];let cy=PAD+(maxColH-colH)/2;for(const s of col){const sz=siteBoxSize(s);posMap[s.id]={x:cx+(colWidths[c]-sz.w)/2,y:cy,...sz};cy+=sz.h+ROW_GAP}cx+=colWidths[c]+COL_GAP}
  const MODE_COLOR={SYNC:'#389E0D',ASYNC:'#1677FF',SYNCMEM:'#722ED1',PRIMARY:'#0078D4'}
  function siteCenter(p){return{x:p.x+p.w/2,y:p.y+p.h/2}}
  function roundRect(c,x,y,w,h,r){c.beginPath();c.moveTo(x+r,y);c.lineTo(x+w-r,y);c.arcTo(x+w,y,x+w,y+r,r);c.lineTo(x+w,y+h-r);c.arcTo(x+w,y+h,x+w-r,y+h,r);c.lineTo(x+r,y+h);c.arcTo(x,y+h,x,y+h-r,r);c.lineTo(x,y+r);c.arcTo(x,y,x+r,y,r);c.closePath()}
  function boxEdgePoint(box,cx,cy,tx,ty){const dx=tx-cx,dy=ty-cy;if(Math.abs(dx)<0.001&&Math.abs(dy)<0.001)return{x:cx,y:cy};const sX=dx!==0?(box.w/2)/Math.abs(dx):Infinity,sY=dy!==0?(box.h/2)/Math.abs(dy):Infinity,scale=Math.min(sX,sY);return{x:cx+dx*scale,y:cy+dy*scale}}
  function drawArrow(x1,y1,x2,y2,color,label){const dx=x2-x1,dy=y2-y1,len=Math.sqrt(dx*dx+dy*dy);if(len<1)return;const ux=dx/len,uy=dy/len,margin=18,sx=x1+ux*margin,sy=y1+uy*margin,ex=x2-ux*margin,ey=y2-uy*margin;ctx.save();ctx.strokeStyle=color;ctx.fillStyle=color;ctx.lineWidth=2.5;ctx.beginPath();ctx.moveTo(sx,sy);ctx.lineTo(ex,ey);ctx.stroke();const aLen=12,aW=6;ctx.beginPath();ctx.moveTo(ex,ey);ctx.lineTo(ex-ux*aLen+uy*aW,ey-uy*aLen-ux*aW);ctx.lineTo(ex-ux*aLen-uy*aW,ey-uy*aLen+ux*aW);ctx.closePath();ctx.fill();if(label){const mx=(sx+ex)/2,my=(sy+ey)/2,perpX=-uy*18,perpY=ux*18,lns=label.split('\n'),lineH=13;ctx.font='bold 10px Segoe UI,sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';const tw=Math.max(...lns.map(l=>ctx.measureText(l).width))+12,th=lns.length*lineH+6;ctx.fillStyle='#fff';ctx.strokeStyle=color;ctx.lineWidth=1.5;roundRect(ctx,mx+perpX-tw/2,my+perpY-th/2,tw,th,4);ctx.fill();ctx.stroke();ctx.fillStyle=color;lns.forEach((ln,i)=>{const ly=my+perpY-((lns.length-1)*lineH/2)+i*lineH;ctx.fillText(ln,mx+perpX,ly)})}ctx.restore()}
  for(const e of edges){const p=posMap[e.from],q=posMap[e.to];if(!p||!q)continue;const cp=siteCenter(p),cq=siteCenter(q),pt=boxEdgePoint(p,cp.x,cp.y,cq.x,cq.y),qt=boxEdgePoint(q,cq.x,cq.y,cp.x,cp.y),color=MODE_COLOR[e.mode]||'#A19F9D',lbl=e.opmode?`${e.mode}\n${e.opmode}`:e.mode;drawArrow(pt.x,pt.y,qt.x,qt.y,color,lbl)}
  const overlayItems=[]
  function drawHostBox(c,x,y,w,h,name,accent){c.save();c.fillStyle='#FFFFFF';c.strokeStyle='#EDEBE9';c.lineWidth=1;roundRect(c,x,y,w,h,5);c.fill();c.stroke();c.strokeStyle=accent;c.fillStyle=accent+'22';c.lineWidth=1.5;roundRect(c,x+8,y+(h-22)/2,22,22,3);c.fill();c.stroke();c.strokeStyle=accent;c.lineWidth=1;for(let i=1;i<=3;i++){const ly=y+(h-22)/2+(22/4)*i;c.beginPath();c.moveTo(x+12,ly);c.lineTo(x+26,ly);c.stroke()}c.fillStyle='#201F1E';c.font='600 10px Consolas,monospace';c.textAlign='left';c.textBaseline='middle';let lbl=name;while(c.measureText(lbl).width>w-38&&lbl.length>4)lbl=lbl.slice(0,-1);if(lbl!==name)lbl+='…';c.fillText(lbl,x+34,y+h/2);c.restore()}
  for(const site of sites){const p=posMap[site.id];if(!p)continue;const isPrimary=inDeg[site.id]===0;const borderColor=isPrimary?'#0078D4':(MODE_COLOR[edges.find(e=>e.to===site.id)?.mode]||'#A19F9D');ctx.save();ctx.fillStyle=isPrimary?'#EFF6FF':'#F9F0FF';ctx.strokeStyle=borderColor;ctx.lineWidth=2;roundRect(ctx,p.x,p.y,p.w,p.h,8);ctx.fill();ctx.stroke();ctx.fillStyle=borderColor;ctx.fillRect(p.x,p.y,p.w,SITE_TITLE_H);ctx.fillStyle='#fff';ctx.font='bold 12px Segoe UI,sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(`Site ${site.id}: ${site.name}`,p.x+p.w/2,p.y+SITE_TITLE_H/2);const hostArr=[...site.hosts],cols=Math.max(1,Math.ceil(Math.sqrt(hostArr.length)));hostArr.forEach((hN,idx)=>{const col=idx%cols,row2=Math.floor(idx/cols),hx=p.x+SITE_PAD+col*(HOST_W+10),hy=p.y+SITE_TITLE_H+SITE_PAD+row2*(HOST_H+10);drawHostBox(ctx,hx,hy,HOST_W,HOST_H,hN,borderColor);overlayItems.push({x:hx,y:hy,w:HOST_W,h:HOST_H,label:hN})});ctx.restore()}
  // Legend
  const modes=[...new Set(edges.map(e=>e.mode))];if(!modes.length)modes.push('PRIMARY')
  const MODE_DESC={SYNC:'SYNC — synchronous (zero data loss)',ASYNC:'ASYNC — asynchronous (minimal overhead)',SYNCMEM:'SYNCMEM — sync memory, async disk',PRIMARY:'PRIMARY site'}
  const legendItems=modes.map(m=>({color:MODE_COLOR[m]||'#A19F9D',label:MODE_DESC[m]||m}))
  const lx=12,ly=canvas.height-14-legendItems.length*18
  ctx.save();ctx.fillStyle='rgba(255,255,255,0.88)';ctx.strokeStyle='#EDEBE9';ctx.lineWidth=1
  roundRect(ctx,lx-6,ly-8,240,legendItems.length*18+16,5);ctx.fill();ctx.stroke()
  legendItems.forEach((item,i)=>{
    const iy=ly+i*18+2
    ctx.strokeStyle=item.color;ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(lx,iy+6);ctx.lineTo(lx+16,iy+6);ctx.stroke()
    ctx.fillStyle=item.color;ctx.beginPath();ctx.moveTo(lx+16,iy+6);ctx.lineTo(lx+10,iy+3);ctx.lineTo(lx+10,iy+9);ctx.closePath();ctx.fill()
    ctx.fillStyle='#323130';ctx.font='10px Segoe UI,sans-serif';ctx.textAlign='left';ctx.textBaseline='middle'
    ctx.fillText(item.label,lx+22,iy+7)
  })
  ctx.restore()

  const overlayDiv=document.getElementById('topo-overlays')
  if(overlayDiv){const sX=canvas.offsetWidth>0?canvas.width/canvas.offsetWidth:1,sY=canvas.offsetHeight>0?canvas.height/canvas.offsetHeight:1;overlayDiv.innerHTML='';overlayDiv.style.width=canvas.offsetWidth+'px';overlayDiv.style.height=canvas.offsetHeight+'px';for(const item of overlayItems){const span=document.createElement('span');span.textContent=item.label;span.style.cssText=`position:absolute;left:${(item.x+34)/sX}px;top:${(item.y+item.h/2-6)/sY}px;width:${(item.w-38)/sX}px;font:600 10px Consolas,monospace;color:transparent;user-select:text;cursor:text;white-space:nowrap;overflow:hidden;pointer-events:all;`;overlayDiv.appendChild(span)}}
}
window.addEventListener('resize',()=>{const canvas=document.getElementById('topo-canvas');if(canvas&&canvas._topoData)drawTopology(canvas._topoData)})

// ============================================================
// RUNTIME DUMPS
// ============================================================
function parseRteDumpFilename(fname){
  // split at '.rtedump.' to separate left (service_host.port) from right (datetime.seq.reason.trc)
  const idx=fname.indexOf('.rtedump.')
  if(idx===-1)return null
  const left=fname.substring(0,idx)
  const right=fname.substring(idx+9)  // skip '.rtedump.'

  // left: <service>_<virtualhost>.<port>
  const usIdx=left.indexOf('_')
  if(usIdx===-1)return null
  const serviceName=left.substring(0,usIdx)
  const hostPort=left.substring(usIdx+1)
  const dotIdx=hostPort.lastIndexOf('.')
  const virtualHost=dotIdx===-1?hostPort:hostPort.substring(0,dotIdx)
  const port=dotIdx===-1?'':hostPort.substring(dotIdx+1)

  // right: <datetime>.<seq>.<reason>.trc — remove trailing .trc first
  const remainder=right.endsWith('.trc')?right.slice(0,-4):right
  const parts=remainder.split('.')
  if(parts.length<3)return null
  const datetime=parts[0]
  const seq=parts[1]
  const reason=parts.slice(2).join('.')

  return{filename:fname,serviceName,virtualHost,port,datetime,reason,seq}
}

function parseRuntimeDumpFilename(fname){
  // Format: {Service}_{Host}_{Port}_runtimedump_{YYYY_MM_DD_HH_MM_SS}.trc
  const rtIdx = fname.toLowerCase().indexOf('_runtimedump_')
  if(rtIdx === -1) return null
  const left = fname.substring(0, rtIdx)
  const right = fname.substring(rtIdx + 13).replace(/\.trc$/i, '')
  const parts = left.split('_')
  if(parts.length < 2) return null
  const serviceName = parts[0]
  const maybePort = parts[parts.length - 1]
  const hasPort = /^\d{4,6}$/.test(maybePort)
  const virtualHost = (hasPort ? parts.slice(1, -1) : parts.slice(1)).join('_')
  const port = hasPort ? maybePort : ''
  // Normalize datetime from 2026_10_02_13_14_07 → 20261002-131407
  const dp = right.split('_')
  const datetime = dp.length === 6 ? dp[0]+dp[1]+dp[2]+'-'+dp[3]+dp[4]+dp[5] : right
  return {filename:fname, serviceName, virtualHost, port, datetime, reason:'runtimedump', seq:'0'}
}

function parseCrashDumpFilename(fname){
  const idx=fname.indexOf('.crashdump.')
  if(idx===-1)return null
  const prefix=fname.substring(0,idx)
  const right=fname.substring(idx+11)
  // Try to parse standard format: serviceName_virtualHost.port
  const usIdx=prefix.indexOf('_')
  let serviceName,virtualHost,port
  if(usIdx!==-1){
    serviceName=prefix.substring(0,usIdx)
    const hostPort=prefix.substring(usIdx+1)
    const dotIdx=hostPort.lastIndexOf('.')
    virtualHost=dotIdx>=0?hostPort.substring(0,dotIdx):hostPort
    port=dotIdx>=0?hostPort.substring(dotIdx+1):''
  } else {
    // Non-standard (e.g. python.crashdump.*): use whole prefix as service name
    serviceName=prefix; virtualHost=''; port=''
  }
  const parts=right.split('.')
  const datetime=parts[0]||''
  const seq=parts[1]||''
  return{filename:fname,serviceName,virtualHost,port,datetime,seq,reason:'crashdump'}
}

function renderRteDumpKnowledge(){
  const links=[
    {
      title:'SAP HANA SQL Reference Guide for SAP HANA Platform',
      section:'Monitoring Views',
      url:'https://help.sap.com/docs/SAP_HANA_PLATFORM/4fe29514fd584807ac9f2a04f6754767/d3c10d23e8334a35afa8d9bdbc102366.html?locale=en-US'
    },
    {
      title:'SAP HANA Cloud, SAP HANA Database SQL Reference Guide',
      section:'Monitoring Views',
      url:'https://help.sap.com/docs/hana-cloud-database/sap-hana-cloud-sap-hana-database-sql-reference-guide/monitoring-views?locale=en-US'
    },
  ]

  let html=`<div class="card"><div class="card-title">📚 Knowledge — Runtime Dumps</div><div class="card-body">
  <p style="font-size:12px;color:#605E5C;margin-bottom:14px;">Reference documentation and resources for SAP HANA Runtime Dumps and Monitoring Views.</p>
  <ul style="list-style:none;padding:0;margin:0;display:flex;flex-direction:column;gap:8px;">`

  for(const l of links){
    html+=`<li style="display:flex;align-items:flex-start;gap:10px;padding:10px 12px;border:1px solid #EDEBE9;border-radius:2px;background:#FAFAFA;">
      <span style="font-size:16px;flex-shrink:0;">🔗</span>
      <div>
        <div style="font-size:12px;font-weight:600;color:#323130;">${escHtml(l.title)}</div>
        <div style="font-size:11px;color:#605E5C;margin:2px 0 6px 0;">${escHtml(l.section)}</div>
        <a href="${escHtml(l.url)}" target="_blank" style="font-size:11px;color:#0078D4;word-break:break-all;">${escHtml(l.url)}</a>
      </div>
    </li>`
  }

  html+=`</ul></div></div>`
  return html
}

function renderRteDumps(dumps,scannedPaths){
  const count=dumps.length
  const pathList=scannedPaths.length
    ?scannedPaths.map(p=>`<code>${escHtml(p)}</code>`).join(', ')
    :'<span style="color:#A19F9D;">none</span>'
  let html=`<div style="margin-bottom:10px;position:relative;">
  <input id="rte-search-input" type="text" placeholder="🔍 Search across all open dump tabs… (double-click result to jump)"
    oninput="rteDumpSearch(this.value)"
    style="width:100%;height:28px;padding:0 8px;border:1px solid #EDEBE9;border-radius:2px;font-family:inherit;font-size:12px;outline:none;"
    onfocus="this.style.borderColor='#0078D4'" onblur="this.style.borderColor='#EDEBE9'">
  <div id="rte-search-results" style="position:absolute;left:0;right:0;z-index:50;"></div>
  </div>
  <div class="card">
  <div class="card-title">💥 Runtime Dumps
    <span style="font-weight:400;font-size:11px;color:#605E5C;margin-left:6px;">${count} dump${count!==1?'s':''} found</span>
  </div>
  <div style="padding:6px 12px 8px 12px;font-size:11px;color:#605E5C;border-bottom:1px solid #EDEBE9;background:#F8F8F7;">
    Scanned: ${pathList}
  </div>
  <div style="overflow-x:auto;max-height:calc(100vh - 200px);overflow-y:auto;">
  <table class="data-table" style="white-space:nowrap;width:auto;min-width:100%;">
  <thead style="position:sticky;top:0;z-index:5;"><tr>
    <th>Date/Time</th>
    <th>Service</th>
    <th>Virtual Host</th>
    <th>Port</th>
    <th>Reason</th>
    <th>Tenant</th>
    <th>File</th>
  </tr></thead><tbody>`

  // group by virtualHost — insert a separator row when host changes
  let lastHost=null
  for(const d of dumps){
    let dtDisplay=d.datetime
    const dtm=d.datetime.match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/)
    if(dtm)dtDisplay=`${dtm[1]}-${dtm[2]}-${dtm[3]} ${dtm[4]}:${dtm[5]}:${dtm[6]}`
    const tenantCell=d.tenant?tag('tag-purple',d.tenant):'<span style="color:#A19F9D;">SYSTEMDB</span>'
    const approxPathLen=(loadedFolderName?loadedFolderName.length+1:0)+(d.scannedPath?d.scannedPath.length+1:0)+d.filename.length
    const pathWarn=approxPathLen>210?`<span title="Estimated path length ~${approxPathLen} chars — may exceed Windows 255 char limit. Use 'Load runtime dump only' to open directly." style="cursor:help;margin-left:4px;">⚠️</span>`  :''

    if(d.virtualHost!==lastHost){
      lastHost=d.virtualHost
      html+=`<tr><td colspan="7" style="background:#F3F2F1;color:#605E5C;font-size:11px;font-weight:600;padding:5px 12px;border-top:2px solid #EDEBE9;border-bottom:1px solid #EDEBE9;">
        🖥️ ${escHtml(d.virtualHost)}
      </td></tr>`
    }

    html+=`<tr style="cursor:pointer;" onclick="rteDumpOpenTab(${d._idx})" oncontextmenu="event.preventDefault();showRteCtxMenu(${d._idx},event.clientX,event.clientY)" title="Click to open dump in new tab">
      <td><span class="mono">${escHtml(dtDisplay)}</span></td>
      <td>${tag('tag-cyan',d.serviceName)}</td>
      <td><span class="mono">${escHtml(d.virtualHost)}</span></td>
      <td><code>${escHtml(d.port)}</code></td>
      <td>${tag('tag-red',d.reason)}</td>
      <td>${tenantCell}</td>
      <td><span class="mono" style="font-size:10px;color:#605E5C;">${escHtml(d.filename)}</span>${pathWarn}</td>
    </tr>`
  }
  html+=`</tbody></table></div></div>`
  return html
}

async function rteDumpOpenTab(idx){
  const d=rteDumpHandles[parseInt(idx)]
  if(!d)return

  const tabId='rte-dump-'+idx
  const tabBar=document.getElementById('rte-tabbar')
  const tabContent=document.getElementById('rte-tabcontent')
  if(!tabBar||!tabContent)return

  // if tab already exists just switch to it
  if(tabBar.querySelector(`[data-rteid="${tabId}"]`)){
    rteTabSwitch(tabId)
    return
  }

  // format label
  let dtDisplay=d.datetime
  const dtm=d.datetime.match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/)
  if(dtm)dtDisplay=`${dtm[2]}-${dtm[3]} ${dtm[4]}:${dtm[5]}`
  const label=`${d.serviceName} · ${d.reason.length>20?d.reason.substring(0,20)+'…':d.reason} · ${dtDisplay}`

  // build tab button with close
  const btn=document.createElement('button')
  btn.dataset.rteid=tabId
  btn.style.cssText='display:inline-flex;align-items:center;gap:6px;height:36px;padding:0 10px 0 14px;border:none;border-bottom:2px solid transparent;background:transparent;font-family:inherit;font-size:11px;color:#605E5C;cursor:pointer;white-space:nowrap;max-width:280px;'
  const labelSpan=document.createElement('span')
  labelSpan.title=d.filename
  labelSpan.style.cssText='overflow:hidden;text-overflow:ellipsis;'
  labelSpan.textContent=label
  const closeBtn=document.createElement('span')
  closeBtn.textContent='×'
  closeBtn.style.cssText='font-size:14px;line-height:1;opacity:0.5;padding:0 2px;'
  closeBtn.onclick=(e)=>{
    e.stopPropagation()
    btn.remove()
    const pnl=tabContent.querySelector(`[data-rtepanel="${tabId}"]`)
    if(pnl)pnl.remove()
    // switch back to overview
    const firstBtn=tabBar.querySelector('button[data-rteid="overview"]')
    if(firstBtn)firstBtn.click()
  }
  btn.appendChild(labelSpan)
  btn.appendChild(closeBtn)
  btn.onclick=()=>rteTabSwitch(tabId)
  tabBar.appendChild(btn)

  // build panel
  const panel=document.createElement('div')
  panel.dataset.rtepanel=tabId
  panel.style.cssText='display:none;overflow-y:auto;height:100%;'
  panel.innerHTML='<div style="padding:16px;color:#A19F9D;font-size:12px;">Loading…</div>'
  tabContent.appendChild(panel)

  rteTabSwitch(tabId)

  const relPath=(loadedFolderName?loadedFolderName+'/':'')+
                (d.scannedPath?d.scannedPath+'/':'')+d.filename
  try{
    const file=await d.handle.getFile()
    const text=await file.text()
    panel.innerHTML=_rteDumpPathBarHtml(relPath)+renderRteDumpFileContent(text,d.filename)
  }catch(e){
    const pathLen=relPath.length
    const isPathTooLong=e.name==='NotFoundError'&&pathLen>210
    const isPermission=e.name==='NotFoundError'||e.name==='NotAllowedError'||e.name==='SecurityError'
    let msg
    if(isPathTooLong){
      msg=`<strong>Path too long (~${pathLen} relative chars)</strong> — Windows has a limit of 255 characters. The full path to this file likely exceeds that limit.<br><br>
        <code style="font-size:10px;word-break:break-all;">${escHtml(relPath)}</code><br><br>
        <button class="btn-sm" onclick="rteDumpOpenViaPickerInTab(${d._idx})">📂 Pick file manually (opens with correct name)</button>
        &nbsp; or enable long path support in Windows: <code>HKLM\\SYSTEM\\CurrentControlSet\\Control\\FileSystem\\LongPathsEnabled = 1</code>`
    } else if(isPermission){
      msg=`Could not read <strong>${escHtml(d.filename)}</strong> — the browser lost access to the directory. Please reload the FSID folder using <strong>Load FSID</strong>.`
    } else {
      msg=`Error: ${escHtml(String(e))}`
    }
    panel.innerHTML=`<div style="padding:16px;"><div class="not-found-msg" style="flex-direction:column;align-items:flex-start;gap:8px;"><span class="nf-icon">⚠️</span><span style="line-height:1.6;">${msg}</span></div></div>`
  }
}

async function rteDumpOpenViaPickerInTab(idx){
  // user picks the file manually (workaround for long path) — use real filename from scan as label
  const d=rteDumpHandles[parseInt(idx)]
  if(!d)return
  let fileHandle
  try{
    ;[fileHandle]=await window.showOpenFilePicker({
      id:'rte-longpath',
      types:[{description:'Runtime Dump',accept:{'text/plain':['.trc','.txt']}}],
      multiple:false,
      ...(_lastPickedHandle?{startIn:_lastPickedHandle}:{})
    })
  }catch(e){if(e.name!=='AbortError')alert('Error: '+e.message);return}
  _lastPickedHandle=fileHandle
  const file=await fileHandle.getFile()
  const text=await file.text()
  // use the real scanned filename as label, not the 8.3 short name
  const realName=d.filename
  const relPath=(loadedFolderName?loadedFolderName+'/':'')+
                (d.scannedPath?d.scannedPath+'/':'')+d.filename
  const tabId='rte-dump-'+idx
  const tabBar=document.getElementById('rte-tabbar')
  const tabContent=document.getElementById('rte-tabcontent')
  if(!tabBar||!tabContent)return
  // replace the error panel content with the real dump
  const existingPanel=tabContent.querySelector(`[data-rtepanel="${tabId}"]`)
  if(existingPanel){
    existingPanel.innerHTML=_rteDumpPathBarHtml(relPath)+renderRteDumpFileContent(text,realName)
    rteTabSwitch(tabId)
    return
  }
  // tab button
  let dtDisplay=d.datetime
  const dtm=d.datetime.match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/)
  if(dtm)dtDisplay=`${dtm[2]}-${dtm[3]} ${dtm[4]}:${dtm[5]}`
  const label=`${d.serviceName} · ${d.reason.length>20?d.reason.substring(0,20)+'…':d.reason} · ${dtDisplay}`
  const btn=document.createElement('button')
  btn.dataset.rteid=tabId
  btn.style.cssText='display:inline-flex;align-items:center;gap:6px;height:36px;padding:0 10px 0 14px;border:none;border-bottom:2px solid transparent;background:transparent;font-family:inherit;font-size:11px;color:#605E5C;cursor:pointer;white-space:nowrap;max-width:280px;'
  const labelSpan=document.createElement('span')
  labelSpan.title=realName
  labelSpan.style.cssText='overflow:hidden;text-overflow:ellipsis;'
  labelSpan.textContent=label
  const closeX=document.createElement('span')
  closeX.textContent='×'
  closeX.style.cssText='font-size:14px;line-height:1;opacity:0.5;padding:0 2px;'
  closeX.onclick=(e)=>{e.stopPropagation();btn.remove();const p=tabContent.querySelector(`[data-rtepanel="${tabId}"]`);if(p)p.remove();tabBar.querySelector('[data-rteid="overview"]')?.click()}
  btn.appendChild(labelSpan);btn.appendChild(closeX)
  btn.onclick=()=>rteTabSwitch(tabId)
  tabBar.appendChild(btn)
  const pnl=document.createElement('div')
  pnl.dataset.rtepanel=tabId
  pnl.style.cssText='display:none;overflow-y:auto;'
  pnl.innerHTML=_rteDumpPathBarHtml(relPath)+renderRteDumpFileContent(text,realName)
  tabContent.appendChild(pnl)
  rteTabSwitch(tabId)
}

async function rteDumpLoadSingle(){
  let fileHandle
  try{
    ;[fileHandle]=await window.showOpenFilePicker({
      id:'rte-single',
      types:[{description:'Runtime Dump',accept:{'text/plain':['.trc','.txt']}}],
      multiple:false,
      ...(_lastPickedHandle?{startIn:_lastPickedHandle}:{})
    })
  }catch(e){if(e.name!=='AbortError')alert('Error: '+e.message);return}
  _lastPickedHandle=fileHandle
  _trackRecentPath(fileHandle._path ? fileHandle._path.replace(/[/\\][^/\\]+$/,'') : null)
  const fname=fileHandle.name
  // Parse filename — fall back to a minimal stub for non-standard names
  const parsed=parseRteDumpFilename(fname)||{
    filename:fname,serviceName:fname.replace(/\..*/,''),virtualHost:'',port:'',
    datetime:'',seq:'0',reason:fname
  }
  const sid=newSessionId()
  const color=FSID_COLORS[fsidSessions.length%FSID_COLORS.length]
  const s={
    id:sid,label:'💥 '+fname,type:'rtedump-single',color,
    captureInfo:'',loadedFiles:{},loadedFolderName:'',
    versionHistoryHandle:null,configFileHandles:[],configRefHandles:{},configRefData:{},
    telemetryHandle:null,nsHistoryHandles:[],
    rteDumpHandles:[{...parsed,handle:fileHandle,scannedPath:fileHandle._path||fname,tenant:'',_idx:0}],
    rteDumpScannedPaths:[],rteDumpHdbFound:true,crashDumpHandles:[],
    topoData:null,hsiLcmLogsData:null,hsiZipFsids:[]
  }
  fsidSessions.push(s)
  activeFsidId=sid
  renderNavTree()
  activateNavItem(sid,'rtedumps')
  await new Promise(r=>setTimeout(r,0))
  rteDumpOpenTab(0)
}

async function rteDumpLoadFolder(){
  let dirHandle
  try{
    dirHandle=await window.showDirectoryPicker({id:'rte-folder',mode:'read',...(_lastPickedHandle?{startIn:_lastPickedHandle}:{})})
  }catch(e){if(e.name!=='AbortError')alert('Error: '+e.message);return}
  _lastPickedHandle=dirHandle
  _trackRecentPath(dirHandle._path||null)
  // scan folder for runtimedump .trc files
  const handles=[]
  try{
    for await(const [name,fh] of dirHandle.entries()){
      if(fh.kind!=='file')continue
      if(!name.toLowerCase().includes('runtimedump')||!name.toLowerCase().endsWith('.trc'))continue
      const parsed=parseRteDumpFilename(name)||parseRuntimeDumpFilename(name)
      if(!parsed)continue
      handles.push({...parsed,handle:fh,scannedPath:'',tenant:''})
    }
  }catch(e){alert('Error reading folder: '+e.message);return}
  if(!handles.length){alert('No runtimedump .trc files found in this folder.');return}
  handles.sort((a,b)=>{
    const h=a.virtualHost.localeCompare(b.virtualHost);if(h!==0)return h
    const sv=a.serviceName.localeCompare(b.serviceName);if(sv!==0)return sv
    return b.datetime.localeCompare(a.datetime)
  })
  handles.forEach((d,i)=>d._idx=i)
  const folderName=dirHandle.name
  const sid=newSessionId()
  const color=FSID_COLORS[fsidSessions.length%FSID_COLORS.length]
  const s={
    id:sid,label:'💥 '+folderName+' ('+handles.length+')',type:'rtedump-single',color,
    captureInfo:'',loadedFiles:{},loadedFolderName:folderName,
    versionHistoryHandle:null,configFileHandles:[],configRefHandles:{},configRefData:{},
    telemetryHandle:null,nsHistoryHandles:[],
    rteDumpHandles:handles,rteDumpScannedPaths:[],rteDumpHdbFound:true,crashDumpHandles:[],
    topoData:null,hsiLcmLogsData:null,hsiZipFsids:[]
  }
  fsidSessions.push(s)
  activeFsidId=sid
  renderNavTree()
  activateNavItem(sid,'rtedumps')
}


// called from the search input in renderRteDumps
function rteDumpSearch(query){
  const q=query.trim().toLowerCase()
  const resultsDiv=document.getElementById('rte-search-results')
  if(!resultsDiv)return
  if(!q){resultsDiv.innerHTML='';return}

  // search in all loaded dump text — we search over filename, reason, serviceName, virtualHost
  // for deeper search we also search the already-rendered tab panels
  const hits=[]

  // quick metadata search over all handles
  for(const d of rteDumpHandles){
    const haystack=(d.filename+' '+d.serviceName+' '+d.reason+' '+d.virtualHost+' '+d.datetime).toLowerCase()
    if(haystack.includes(q)){
      hits.push({type:'meta',d,match:null})
    }
  }

  // search inside open tab panels
  for(const panel of document.querySelectorAll('#rte-tabcontent [data-rtepanel]')){
    const pid=panel.dataset.rtepanel
    if(pid==='overview')continue
    // walk all text nodes
    const walker=document.createTreeWalker(panel,NodeFilter.SHOW_TEXT)
    let node,lineHits=[]
    while((node=walker.nextNode())){
      const txt=node.textContent
      if(txt.toLowerCase().includes(q)&&txt.trim().length>2){
        // find nearest named ancestor (collapse-header span or th/td)
        let el=node.parentElement
        while(el&&el!==panel&&!el.matches('.collapse-header,.collapse-panel')){el=el.parentElement}
        const sectionHeader=el&&el.matches('.collapse-panel')
          ?el.querySelector(':scope > .collapse-header')
          :null
        const sectionLabel=sectionHeader?sectionHeader.textContent.trim().substring(0,60):''
        const context=txt.trim().substring(0,100)
        lineHits.push({panelId:pid,sectionEl:el,sectionLabel,context})
      }
    }
    // deduplicate by sectionEl
    const seen=new Set()
    for(const h of lineHits){
      const key=h.sectionLabel+h.context.substring(0,30)
      if(!seen.has(key)){seen.add(key);hits.push({type:'content',...h})}
    }
  }

  if(!hits.length){resultsDiv.innerHTML='<div style="padding:6px 8px;color:#A19F9D;font-size:11px;">No results</div>';return}

  let html='<div style="max-height:320px;overflow-y:auto;border:1px solid #EDEBE9;border-radius:2px;background:#fff;">'
  for(let i=0;i<Math.min(hits.length,100);i++){
    const h=hits[i]
    if(h.type==='meta'){
      let dt=h.d.datetime
      const m=dt.match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/)
      if(m)dt=`${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}`
      html+=`<div style="padding:5px 10px;border-bottom:1px solid #F3F2F1;cursor:pointer;font-size:11px;"
        title="Double-click to open dump"
        ondblclick="rteDumpOpenTab(${h.d._idx})">
        <span style="color:#0078D4;font-weight:600;">${escHtml(h.d.serviceName)}</span>
        <span style="color:#605E5C;margin:0 6px;">·</span>
        <span style="color:#CF1322;">${escHtml(h.d.reason)}</span>
        <span style="color:#605E5C;margin:0 6px;">·</span>
        <span class="mono" style="color:#605E5C;">${escHtml(dt)}</span>
        <span style="font-size:10px;color:#A19F9D;margin-left:6px;">(metadata)</span>
      </div>`
    } else {
      // highlight match in context
      const ctx=h.context
      const lo=ctx.toLowerCase()
      const idx2=lo.indexOf(q)
      let display=escHtml(ctx)
      if(idx2>=0){
        const pre=escHtml(ctx.substring(0,idx2))
        const match=escHtml(ctx.substring(idx2,idx2+q.length))
        const post=escHtml(ctx.substring(idx2+q.length))
        display=`${pre}<mark style="background:#FFF176;padding:0;">${match}</mark>${post}`
      }
      html+=`<div style="padding:5px 10px;border-bottom:1px solid #F3F2F1;cursor:pointer;font-size:11px;"
        title="Double-click to jump to section"
        ondblclick="rteDumpJumpTo('${escHtml(h.panelId)}','${escHtml(h.sectionLabel.replace(/'/g,"\\'"))}')">
        <div style="color:#605E5C;font-size:10px;margin-bottom:2px;font-family:Consolas,monospace;">${escHtml(h.sectionLabel||h.panelId)}</div>
        <span class="mono" style="color:#323130;">${display}</span>
      </div>`
    }
  }
  if(hits.length>100)html+=`<div style="padding:4px 10px;font-size:10px;color:#A19F9D;">${hits.length-100} more results…</div>`
  html+='</div>'
  resultsDiv.innerHTML=html
}

function rteDumpTabSearch(uid,query,resId){
  const q=query.trim().toLowerCase()
  const resultsDiv=document.getElementById(resId)
  if(!resultsDiv)return
  if(!q){resultsDiv.innerHTML='';return}

  // find the panel that contains this search bar (parent with data-rtepanel)
  const searchInput=document.getElementById(`rte-ts-${uid}`)
  if(!searchInput)return
  let panel=searchInput.parentElement
  while(panel&&!panel.dataset.rtepanel)panel=panel.parentElement
  if(!panel)return

  const hits=[]
  const seen=new Set()
  const walker=document.createTreeWalker(panel,NodeFilter.SHOW_TEXT)
  let node
  while((node=walker.nextNode())){
    const txt=node.textContent
    if(!txt.toLowerCase().includes(q)||txt.trim().length<3)continue
    // find nearest collapse-panel ancestor
    let el=node.parentElement
    while(el&&el!==panel&&!el.classList.contains('collapse-panel'))el=el.parentElement
    if(!el||el===panel)continue
    const hdr=el.querySelector(':scope > .collapse-header')
    const sectionLabel=hdr?hdr.textContent.trim().substring(0,80):''
    const context=txt.trim().substring(0,120)
    const key=sectionLabel+context.substring(0,40)
    if(!seen.has(key)){
      seen.add(key)
      hits.push({el,sectionLabel,context})
    }
  }

  if(!hits.length){resultsDiv.innerHTML='<div style="border:1px solid #EDEBE9;border-radius:2px;background:#fff;padding:6px 8px;font-size:11px;color:#A19F9D;">No results</div>';return}

  let html='<div style="max-height:280px;overflow-y:auto;border:1px solid #EDEBE9;border-radius:2px;background:#fff;">'
  const show=Math.min(hits.length,80)
  for(let i=0;i<show;i++){
    const h=hits[i]
    const ctx=h.context
    const lo=ctx.toLowerCase()
    const idx2=lo.indexOf(q)
    let display=escHtml(ctx)
    if(idx2>=0){
      display=escHtml(ctx.substring(0,idx2))
        +`<mark style="background:#FFF176;padding:0;">${escHtml(ctx.substring(idx2,idx2+q.length))}</mark>`
        +escHtml(ctx.substring(idx2+q.length))
    }
    // store section label on element for jump
    const elId=h.el.id||(`rte-hit-${uid}-${i}`)
    if(!h.el.id)h.el.id=elId
    html+=`<div style="padding:5px 10px;border-bottom:1px solid #F3F2F1;cursor:pointer;font-size:11px;"
      title="Double-click to jump"
      ondblclick="rteDumpTabJump('${elId}','${escHtml(q.replace(/'/g,"\\'"))}')">
      <div style="font-family:Consolas,monospace;font-size:10px;color:#605E5C;margin-bottom:2px;">${escHtml(h.sectionLabel)}</div>
      <span class="mono" style="color:#323130;">${display}</span>
    </div>`
  }
  if(hits.length>show)html+=`<div style="padding:4px 10px;font-size:10px;color:#A19F9D;">${hits.length-show} more…</div>`
  html+='</div>'
  resultsDiv.innerHTML=html
}

function rteDumpTabJump(elId,query){
  const el=document.getElementById(elId)
  if(!el)return
  // open all ancestor collapse-panels up to the tab panel root
  let ancestor=el
  while(ancestor){
    if(ancestor.classList&&ancestor.classList.contains('collapse-panel'))
      ancestor.classList.add('open')
    if(ancestor.dataset&&ancestor.dataset.rtepanel)break
    ancestor=ancestor.parentElement
  }
  el.classList.add('open')
  setTimeout(()=>{
    el.scrollIntoView({block:'start',behavior:'smooth'})
    el.style.outline='2px solid #0078D4'
    setTimeout(()=>el.style.outline='',20000)
    // highlight matching text inside the element
    if(query){
      const addedMarks=[]
      const q=query.toLowerCase()
      const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT)
      const nodes=[]
      let n
      while((n=walker.nextNode())){
        if(n.textContent.toLowerCase().includes(q))nodes.push(n)
      }
      for(const textNode of nodes){
        const txt=textNode.textContent
        const lo=txt.toLowerCase()
        const idx=lo.indexOf(q)
        if(idx<0)continue
        const parent=textNode.parentNode
        if(!parent)continue
        const before=document.createTextNode(txt.substring(0,idx))
        const mark=document.createElement('mark')
        mark.style.cssText='background:#FFF176;padding:0;border-radius:2px;'
        mark.textContent=txt.substring(idx,idx+q.length)
        const after=document.createTextNode(txt.substring(idx+q.length))
        parent.insertBefore(before,textNode)
        parent.insertBefore(mark,textNode)
        parent.insertBefore(after,textNode)
        parent.removeChild(textNode)
        addedMarks.push(mark)
      }
      // remove highlights after 4s
      setTimeout(()=>{
        for(const m of addedMarks){
          const p=m.parentNode
          if(p){p.replaceChild(document.createTextNode(m.textContent),m);p.normalize()}
        }
      },20000)
    }
  },30)
}

function rteTabSwitch(id){
  const tabBar=document.getElementById('rte-tabbar')
  const tabContent=document.getElementById('rte-tabcontent')
  if(!tabBar||!tabContent)return
  tabBar.querySelectorAll('button[data-rteid]').forEach(b=>{
    const a=b.dataset.rteid===id
    b.style.color=a?'#0078D4':'#605E5C'
    b.style.borderBottom=a?'2px solid #0078D4':'2px solid transparent'
    b.style.fontWeight=a?'600':'normal'
    b.style.background=a?'#EFF6FC':'transparent'
  })
  tabContent.querySelectorAll('[data-rtepanel]').forEach(p=>p.style.display='none')
  const active=tabContent.querySelector(`[data-rtepanel="${id}"]`)
  if(active)active.style.display='block'
}

function rteDumpJumpTo(panelId,sectionLabel){
  const tabBar=document.getElementById('rte-tabbar')
  const tabContent=document.getElementById('rte-tabcontent')
  if(!tabBar||!tabContent)return
  // switch to the tab
  const tabBtn=tabBar.querySelector(`[data-rteid="${panelId}"]`)
  if(tabBtn)tabBtn.click()
  // find the collapse-panel whose header contains the sectionLabel
  const panel=tabContent.querySelector(`[data-rtepanel="${panelId}"]`)
  if(!panel)return
  // search for matching header
  for(const cp of panel.querySelectorAll('.collapse-panel')){
    const hdr=cp.querySelector(':scope > .collapse-header')
    if(hdr&&hdr.textContent.trim().includes(sectionLabel.substring(0,40))){
      // open it if not already
      if(!cp.classList.contains('open'))cp.classList.add('open')
      setTimeout(()=>cp.scrollIntoView({block:'start',behavior:'smooth'}),50)
      // flash highlight
      cp.style.outline='2px solid #0078D4'
      setTimeout(()=>cp.style.outline='',1500)
      return
    }
  }
}

function parseRteSemiCsvLine(line){
  // parse ;"value";"val2";123; — handles quoted and unquoted
  const result=[]
  let i=0
  while(i<line.length){
    if(line[i]==='"'){
      i++
      let val='',escaped=false
      while(i<line.length){
        if(escaped){val+=line[i];escaped=false}
        else if(line[i]==='\\'){escaped=true}
        else if(line[i]==='"'){i++;break}
        else val+=line[i]
        i++
      }
      result.push(val)
      if(line[i]===';')i++
    } else {
      const end=line.indexOf(';',i)
      if(end===-1){result.push(line.substring(i));break}
      result.push(line.substring(i,end))
      i=end+1
    }
  }
  return result
}

// ── AI Analysis Prompts for STATISTICS sections ───────────────────────────
if(!window._rteAiPromptData) window._rteAiPromptData = {}

function showRteAiPrompts(uid, event){
  event.stopPropagation()
  const existing = document.getElementById('rte-ai-menu')
  if(existing){ existing.remove(); return }
  const idx = window._rteAiDumpIndex?.[uid] || {}
  const menu = document.createElement('div')
  menu.id = 'rte-ai-menu'
  menu.style.cssText = 'position:fixed;z-index:9999;background:#fff;border:1px solid #EDEBE9;border-radius:4px;box-shadow:0 4px 20px rgba(0,0,0,0.18);padding:12px;min-width:480px;'
  const rect = event.target.getBoundingClientRect()
  const top = Math.min(rect.bottom + 4, window.innerHeight - 120)
  const left = Math.min(rect.left, window.innerWidth - 500)
  menu.style.top = top + 'px'
  menu.style.left = left + 'px'
  const rows = [
    { issue:'LogShippingTimeout', view:'M_SYSTEM_REPLICATION_PRIMARY_STATISTICS', sbid: idx.mSrpStat }
  ]
  const rowsHtml = rows.map(r => {
    const hasData = !!r.sbid
    const copyBtn = hasData
      ? `<button id="rte-ai-copy-btn-${r.sbid}" onclick="window._copyRteAiPrompt('${r.sbid}')" style="font-size:10px;padding:2px 10px;background:#0078D4;color:#fff;border:none;border-radius:2px;cursor:pointer;white-space:nowrap;">Copy Prompt and Data</button>`
      : `<button disabled style="font-size:10px;padding:2px 10px;background:#F3F2F1;color:#A19F9D;border:none;border-radius:2px;cursor:default;white-space:nowrap;" title="View not found in this dump">Copy Prompt and Data</button>`
    return `<tr>
      <td style="padding:5px 10px;border:1px solid #EDEBE9;white-space:nowrap;">${r.issue}</td>
      <td style="padding:5px 10px;border:1px solid #EDEBE9;white-space:nowrap;font-family:'Consolas',monospace;font-size:10px;">${r.view}</td>
      <td style="padding:5px 10px;border:1px solid #EDEBE9;">${copyBtn}</td>
    </tr>`
  }).join('')
  menu.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
      <span style="font-size:12px;font-weight:700;color:#323130;">🤖 AI Analysis Prompts</span>
      <button onclick="document.getElementById('rte-ai-menu').remove()" style="background:transparent;border:none;cursor:pointer;font-size:14px;color:#A19F9D;padding:0 2px;line-height:1;">✕</button>
    </div>
    <table style="width:100%;border-collapse:collapse;font-size:11px;">
      <thead><tr style="background:#F3F2F1;">
        <th style="padding:4px 10px;text-align:left;border:1px solid #EDEBE9;font-weight:600;">Issue</th>
        <th style="padding:4px 10px;text-align:left;border:1px solid #EDEBE9;font-weight:600;">View</th>
        <th style="padding:4px 10px;text-align:left;border:1px solid #EDEBE9;font-weight:600;">Prompt</th>
      </tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>`
  document.body.appendChild(menu)
  setTimeout(()=>{
    function _closeAiMenu(e){ if(!menu.contains(e.target)){ menu.remove(); document.removeEventListener('mousedown',_closeAiMenu) } }
    document.addEventListener('mousedown', _closeAiMenu)
  }, 0)
}

window._copyRteAiPrompt = function(sbid){
  const data = window._rteAiPromptData?.[sbid]
  if(!data){ alert('Data not available for this section.'); return }
  const headers = data.cols.map(c => c.replace(/\s*\[.*?\]/,'').trim())
  let tableText = headers.join('\t') + '\n'
  for(const row of data.parsedRows) tableText += headers.map((_,i) => row[i]??'').join('\t') + '\n'
  const contextBlock = [
    data.filename ? `File: ${data.filename}` : '',
    data.headerText || ''
  ].filter(Boolean).join('\n\n')
  const PROMPT = `You are a Senior SAP HANA Support Engineer specializing in System Replication. Analyze the following output from \`M_SYSTEM_REPLICATION_PRIMARY_STATISTICS\` and produce a structured technical report in English.

**Format the output exactly as follows:**

---

**0. Context block** — reproduce the following information verbatim at the very top of the output, formatted as a fenced code block:

File name
The full ===...=== runtime dump header (PID, Rundirectory, Process start time, Runtime dump times, SectionTimeout, KillTimeout, Runtime Dump Filter)

**1. Header block:**
- Title: \`M_SYSTEM_REPLICATION_PRIMARY_STATISTICS — Deep Dive\`
- One-sentence description of what this view is and what it represents.

**2. "At a Glance" summary table** with one column per secondary site, showing:
- Mode (SYNC / ASYNC)
- Status with text-based status light indicator:
  - \`[● RED]    ERROR\`
  - \`[● AMBER]  INITIALIZING\`
  - \`[● GREEN]  ACTIVE\`
- Problem (short phrase)
- Severity (Critical / Moderate / OK)

**3. Warning-only detail tables**, grouped by the following sections (only include a section if it contains at least one warning row):
- Identity & Basic Configuration
- Connection Stability
- Log Sending
- Log Shipping
- Log Replay
- Full Replica Statistics
- Current Transfer in Progress
- Async Log Shipping Buffer
- Backup Consistency

Each table has four columns: \`Column\` | \`Site X\` (one per secondary) | \`What it means\`

Rules for the detail tables:
- **Only include rows that have a warning.** Skip all rows without issues.
- Mark each warning with \`[!]\` at the start of the "What it means" cell.
- For critical warnings use \`[!! CRITICAL]\` instead.
- Convert all raw byte values to human-readable units (MB / GB / TB).
- Convert all microsecond values to human-readable durations (seconds / minutes / hours / days).
- In the "What it means" column: explain the column's purpose, what the value indicates, and why it is a problem. If a value is abnormal, state what a normal value looks like for comparison.

**4. Summary section** titled \`Summary — What You're Looking At\`:
- For each secondary site: one bold lead sentence stating the site ID, mode, status,
  and the single most important problem. Then 3–5 tight bullet points covering:
  root cause, key metrics (use converted units), and immediate risk (bold).
- One final short paragraph on the common root cause across all sites, if applicable.
- No prose paragraphs. Bullets only, except for the common root cause line.

**5. Known Limitations section** titled \`Known Limitations of This View\`:
- 4–6 short bullet points maximum.
- Use \`inline code\` formatting for all column and view names.
- Each bullet: one or two sentences. No nested lists.
- Cover: timestamp locality, cumulative counters, point-in-time snapshot,
  primary-only visibility, BACKUP_HISTORY_COMPLETE semantics.

---

**Tone and style:**
- Technical but accessible — assume the reader understands HANA concepts but not every column name.
- No filler phrases, no pleasantries.
- Use bold for critical values.
- All output in English.

---

Here is the context:

${contextBlock}

Here is the data:

${tableText}`
  navigator.clipboard.writeText(PROMPT).then(()=>{
    const btn = document.getElementById('rte-ai-copy-btn-'+sbid)
    if(btn){ btn.textContent='✓ Copied!'; btn.style.background='#107C10'; setTimeout(()=>{ btn.textContent='Copy Prompt and Data'; btn.style.background='#0078D4' }, 2000) }
  }).catch(()=>{ alert('Copy to clipboard failed.') })
}

function _showRptTraceCtx(e,hk,lineIdx){
  document.getElementById('_rpt-trace-ctx')?.remove()
  const bag=window._rptTraceHandles?.[hk]
  if(!bag)return
  const hit=bag.hits[lineIdx]
  if(!hit)return
  const menu=document.createElement('div')
  menu.id='_rpt-trace-ctx'
  menu.style.cssText=`position:fixed;left:${e.clientX}px;top:${e.clientY}px;background:#fff;border:1px solid #EDEBE9;border-radius:3px;box-shadow:0 2px 8px rgba(0,0,0,0.15);z-index:9999;min-width:200px;overflow:hidden;`
  menu.innerHTML=`<div style="padding:5px 10px 4px;font-size:10px;color:#A19F9D;border-bottom:1px solid #F3F2F1;font-family:'Consolas','Courier New',monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(hit.name)}</div>`+
    `<div onmouseenter="this.style.background='#F3F2F1'" onmouseleave="this.style.background=''" onclick="_rptJumpToTrace('${hk}',${lineIdx})" style="padding:7px 12px;font-size:11px;cursor:pointer;color:#323130;">📂 Open in Trace Explorer</div>`
  document.body.appendChild(menu)
  const hide=ev=>{if(!menu.contains(ev.target)){menu.remove();document.removeEventListener('click',hide)}}
  setTimeout(()=>document.addEventListener('click',hide),0)
}
async function _rptJumpToTrace(hk,lineIdx){
  document.getElementById('_rpt-trace-ctx')?.remove()
  const bag=window._rptTraceHandles?.[hk]
  if(!bag)return
  const hit=bag.hits[lineIdx]
  if(!hit)return
  const targetSess=sess(bag.sid)
  if(!targetSess?.traceExplorerData)return
  targetSess.traceExplState={
    sid:bag.sid,serverIdx:bag.srvIdx,stack:[],entries:[],
    viewingFile:{name:hit.name,handle:hit.handle,_path:hit.handle?._path||'',offset:0,fileSize:0,
      _searchTerms:bag.srTerms.map(t=>typeof t==='string'?{text:t,bg:'#808080',fg:null}:t),_termFilterOnly:true},
    sortCol:'name',sortDir:'asc',scrollTop:0,serverStates:{}
  }
  activeFsidId=bag.sid
  activateNavItem(bag.sid,'traceexplorer')
}

function _rteDumpPathBarHtml(relPath){
  const esc=escHtml(relPath)
  return `<div style="display:flex;align-items:center;gap:8px;padding:5px 12px;background:#F3F2F1;border-bottom:1px solid #EDEBE9;position:sticky;top:0;z-index:2;min-height:28px;">`+
    `<span style="font-size:10px;color:#605E5C;font-family:'Consolas','Courier New',monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;direction:rtl;text-align:left;flex:1;" title="${esc}">${esc}</span>`+
    `<button data-copy-path="${esc}" onclick="_rteCopyPathBtn(this)" style="flex-shrink:0;padding:2px 8px;font-size:10px;border:1px solid #C8C6C4;border-radius:2px;background:#fff;color:#323130;cursor:pointer;font-family:inherit;white-space:nowrap;">📋 Copy Path</button>`+
    `</div>`
}
function _rteCopyPathBtn(btn){
  const path=btn.dataset.copyPath
  navigator.clipboard.writeText(path).then(()=>{
    const o=btn.textContent;btn.textContent='✓ Copied!';btn.style.background='#DFF6DD';btn.style.color='#107C10';btn.style.borderColor='#107C10'
    setTimeout(()=>{btn.textContent=o;btn.style.background='#fff';btn.style.color='#323130';btn.style.borderColor='#C8C6C4'},1500)
  }).catch(()=>alert('Copy to clipboard failed.'))
}

function renderRteDumpFileContent(text,filename){
  // unique prefix per render call to avoid ID collisions across tabs
  const uid='r'+Math.random().toString(36).slice(2,8)
  if(!window._rteAiDumpIndex)window._rteAiDumpIndex={}
  window._rteAiDumpIndex[uid]={}
  const rawLines=text.split('\n').map(l=>l.replace(/\r$/,''))

  // Real top-level section header: starts at col 0 with [UPPERCASE_NAME]
  // but NOT [OK] (which is a section footer)
  function isSectionStart(line){
    return /^\[([A-Z][A-Z_0-9]*)\]/.test(line)&&!/^\[OK[\] ]/.test(line)
  }

  // Split into preLines (before first section) + sections[]
  const sections=[]
  let curSec=null
  const preLines=[]
  for(const line of rawLines){
    if(isSectionStart(line)){
      if(curSec)sections.push(curSec)
      const m=line.match(/^\[([A-Z][A-Z_0-9]*)\]/)
      curSec={name:m[1],headerLine:line,lines:[]}
    } else if(!curSec){
      preLines.push(line)
    } else {
      curSec.lines.push(line)
    }
  }
  if(curSec)sections.push(curSec)

  // store dump context for AI prompts
  window._rteAiDumpIndex[uid].filename = filename || ''
  const _tocIdx = preLines.findIndex(l => l.trim().startsWith('Table of contents'))
  const _headerLines = _tocIdx >= 0 ? preLines.slice(0, _tocIdx) : preLines
  window._rteAiDumpIndex[uid].headerText = _headerLines.filter(l=>l.trim()).join('\n')

  let html=''

  // ── 1) RAW HEADER BLOCK: preLines + [BUILD] section ────────────────────
  const buildSec=sections.find(s=>s.name==='BUILD')
  const rawHeaderLines=[...preLines]
  if(buildSec){rawHeaderLines.push(buildSec.headerLine,...buildSec.lines)}
  if(rawHeaderLines.some(l=>l.trim())){
    html+=`<div style="background:#F8F8F7;border-bottom:1px solid #EDEBE9;padding:10px 14px;">
    <pre style="font-family:'Consolas','Courier New',monospace;font-size:11px;color:#323130;margin:0;white-space:pre-wrap;word-break:break-all;">${escHtml(rawHeaderLines.join('\n'))}</pre>
    </div>`
  }

  // ── 2) COLLAPSIBLE SECTIONS ──────────────────────────────────────────────
  const tocItems=[]
  const blockDivs=[]
  let blockIdx=0
  const mkid=()=>`${uid}-${blockIdx++}`

  for(const sec of sections){
    if(sec.name==='BUILD')continue  // already rendered in raw header

    const bid=mkid()

    if(sec.name==='STATISTICS'){
      // ── STATISTICS: parse M_xxx table sub-blocks ──
      // split section content into sub-blocks by empty line
      const subBlocks=[]
      let cur=[]
      for(const l of sec.lines){
        if(l.trim()===''){if(cur.length)subBlocks.push(cur);cur=[]}
        else cur.push(l)
      }
      if(cur.length)subBlocks.push(cur)

      const statsToc=[]
      const statsDivs=[]

      for(const block of subBlocks){
        if(!block.length)continue
        const firstLine=block[0].trim()
        // skip [OK]/-- footer blocks
        if(/^\[OK\]/.test(firstLine)||firstLine==='--')continue

        const footerIdx=block.findIndex((l,i)=>i>0&&l.trim().startsWith('('))
        const tableHeader=firstLine
        const colLine=block.length>1?block[1].trim():''
        const dataEnd=footerIdx>=0?footerIdx:block.length
        const dataLines=block.slice(2,dataEnd)
        const footerLine=footerIdx>=0?block[footerIdx].trim():''
        const tableName=tableHeader.split('[')[0].trim()
        const fmatch=footerLine.match(/,\s*(\d+)\s*rows?\s+in\s+([\d.]+us)/)
        const isTableBlock=colLine.startsWith('"')||colLine.startsWith("'")
        const sbid=mkid()

        if(!isTableBlock){
          const rawContent=block.slice(1,dataEnd).join('\n')
          statsToc.push({id:sbid,name:tableName,rows:-1})
          statsDivs.push(`<div class="collapse-panel" id="${sbid}">
            <div class="collapse-header" onclick="toggleCollapse('${sbid}')" style="font-family:'Consolas','Courier New',monospace;font-size:11px;">
              <span style="color:#323130;">${escHtml(tableHeader)}</span>
              <span class="collapse-arrow">&#9654;</span>
            </div>
            <div class="collapse-body">
              <pre style="font-family:'Consolas','Courier New',monospace;font-size:11px;color:#323130;margin:0;padding:8px;white-space:pre-wrap;word-break:break-all;max-height:400px;overflow-y:auto;">${escHtml(rawContent)}</pre>
            </div></div>`)
          continue
        }

        // parse table
        const cols=parseRteSemiCsvLine(colLine)
        const colWidths=cols.map(c=>Math.min(80,c.replace(/\s*\[.*?\]/,'').trim().length))
        const parsedRows=[]
        for(const dl of dataLines){
          if(!dl.trim())continue
          const vals=parseRteSemiCsvLine(dl.trim())
          parsedRows.push(vals)
          for(let ci=0;ci<cols.length;ci++){const len=Math.min(80,(vals[ci]??'').length);if(len>colWidths[ci])colWidths[ci]=len}
        }
        const PX=7.5
        let tbl=`<div style="overflow-x:auto;max-height:360px;overflow-y:auto;"><table class="data-table" style="table-layout:auto;width:auto;"><thead style="position:sticky;top:0;z-index:3;"><tr>`
        for(let ci=0;ci<cols.length;ci++){
          tbl+=`<th title="${escHtml(cols[ci])}" style="min-width:${Math.round(colWidths[ci]*PX)}px;">${escHtml(cols[ci].replace(/\s*\[.*?\]/,'').trim())}</th>`
        }
        tbl+=`</tr></thead><tbody>`
        if(!parsedRows.length){
          tbl+=`<tr><td colspan="${cols.length}" style="color:#A19F9D;text-align:center;font-style:italic;">No data</td></tr>`
        } else {
          for(const vals of parsedRows){
            tbl+=`<tr>`
            for(let ci=0;ci<cols.length;ci++){
              const v=vals[ci]??''
              const isNum=v!==''&&!isNaN(Number(v))&&v.trim()!==''
              const display=v.length>80?v.substring(0,80)+'…':v
              const titleAttr=v.length>80?` title="${escHtml(v)}"`:''
              tbl+=`<td style="${isNum?'text-align:right;':''}"${titleAttr}><span class="mono">${escHtml(display)}</span></td>`
            }
            tbl+=`</tr>`
          }
        }
        tbl+=`</tbody></table></div>`
        if(footerLine)tbl+=`<div style="font-size:10px;color:#A19F9D;padding:3px 10px;">${escHtml(footerLine)}</div>`

        const rowBadge=fmatch&&parseInt(fmatch[1])>0
          ?`<span style="margin-left:8px;font-size:10px;background:#EFF6FF;color:#0078D4;border:1px solid #BAD7FF;border-radius:2px;padding:1px 6px;">${fmatch[1]} rows</span>`
          :`<span style="margin-left:8px;font-size:10px;color:#A19F9D;">0 rows</span>`
        const isAiView=/^M_SYSTEM_REPLICATION_PRIMARY_STATISTICS/.test(tableName)
        if(isAiView){ if(!window._rteAiPromptData)window._rteAiPromptData={}; window._rteAiPromptData[sbid]={cols,parsedRows,tableName,filename:window._rteAiDumpIndex[uid].filename,headerText:window._rteAiDumpIndex[uid].headerText}; window._rteAiDumpIndex[uid].mSrpStat=sbid }
        statsToc.push({id:sbid,name:tableName,rows:fmatch?parseInt(fmatch[1]):0})
        statsDivs.push(`<div class="collapse-panel" id="${sbid}">
          <div class="collapse-header" onclick="toggleCollapse('${sbid}')" style="font-family:'Consolas','Courier New',monospace;font-size:11px;">
            <span style="color:#323130;">${escHtml(tableHeader)}${rowBadge}</span>
            <span class="collapse-arrow">&#9654;</span>
          </div>
          <div class="collapse-body" style="padding:0;">${tbl}</div></div>`)
      }

      // statistics inner content: just the sub-blocks, no TOC
      const statsInner=`<div style="padding:8px;">${statsDivs.join('')}</div>`

      tocItems.push({id:bid,name:'STATISTICS'})
      blockDivs.push(`<div class="collapse-panel" id="${bid}">
        <div class="collapse-header" onclick="toggleCollapse('${bid}')" style="font-family:'Consolas','Courier New',monospace;font-size:11px;">
          <span style="color:#323130;font-weight:600;">${escHtml(sec.headerLine)}</span>
          <span class="collapse-arrow">&#9654;</span>
        </div>
        <div class="collapse-body" style="padding:0;">${statsInner}</div></div>`)

    } else {
      // ── OTHER SECTIONS: raw collapsible ──
      const rawContent=sec.lines.join('\n')
      tocItems.push({id:bid,name:sec.name})
      blockDivs.push(`<div class="collapse-panel" id="${bid}">
        <div class="collapse-header" onclick="toggleCollapse('${bid}')" style="font-family:'Consolas','Courier New',monospace;font-size:11px;">
          <span style="color:#323130;font-weight:600;">${escHtml(sec.headerLine)}</span>
          <span class="collapse-arrow">&#9654;</span>
        </div>
        <div class="collapse-body">
          <pre style="font-family:'Consolas','Courier New',monospace;font-size:11px;color:#323130;margin:0;padding:8px 14px;white-space:pre-wrap;word-break:break-all;max-height:500px;overflow-y:auto;">${escHtml(rawContent)}</pre>
        </div></div>`)
    }
  }

  // ── search bar + AI Prompts button ──────────────────────────────────────
  const searchBarId=`rte-ts-${uid}`
  const searchResId=`rte-tr-${uid}`
  const searchBar=`<div style="padding:8px 8px 4px 8px;display:flex;align-items:center;gap:8px;">
    <div style="flex:1;position:relative;">
      <input id="${searchBarId}" type="text" placeholder="🔍 Search in this dump… (double-click result to jump)"
        oninput="rteDumpTabSearch('${uid}',this.value,'${searchResId}')"
        style="width:100%;height:26px;padding:0 8px;box-sizing:border-box;border:1px solid #EDEBE9;border-radius:2px;font-family:'Consolas','Courier New',monospace;font-size:11px;outline:none;"
        onfocus="this.style.borderColor='#0078D4'" onblur="this.style.borderColor='#EDEBE9'">
      <div id="${searchResId}" style="position:absolute;left:0;right:0;z-index:50;"></div>
    </div>
    <button onclick="showRteAiPrompts('${uid}',event)" style="flex-shrink:0;font-size:11px;padding:0 10px;background:transparent;border:1px solid #0078D4;border-radius:2px;cursor:pointer;color:#0078D4;height:26px;white-space:nowrap;">🤖 AI Prompts</button>
  </div>`

  html=searchBar+html
  html+=`<div style="padding:8px;">${blockDivs.join('')}</div>`
  return html
}

// ============================================================
// CRASH DUMPS
// ============================================================
function renderCrashDumps(dumps,scannedPaths){
  const count=dumps.length
  const pathList=scannedPaths.length?scannedPaths.map(p=>`<code>${escHtml(p)}</code>`).join(', '):'<span style="color:#A19F9D;">none</span>'
  let html=`<div class="card">
  <div class="card-title">🛑 Crash Dumps
    <span style="font-weight:400;font-size:11px;color:#605E5C;margin-left:6px;">${count} dump${count!==1?'s':''} found</span>
  </div>
  <div style="padding:6px 12px 8px 12px;font-size:11px;color:#605E5C;border-bottom:1px solid #EDEBE9;background:#F8F8F7;">
    Scanned: ${pathList}
  </div>
  <div class="card-body" style="padding:0;">
  <table style="width:100%;border-collapse:collapse;font-size:12px;">
  <thead><tr style="background:#F3F2F1;">
    <th style="padding:6px 12px;text-align:left;font-weight:600;border-bottom:1px solid #EDEBE9;">Date/Time</th>
    <th style="padding:6px 12px;text-align:left;font-weight:600;border-bottom:1px solid #EDEBE9;">Service</th>
    <th style="padding:6px 12px;text-align:left;font-weight:600;border-bottom:1px solid #EDEBE9;">Host</th>
    <th style="padding:6px 12px;text-align:left;font-weight:600;border-bottom:1px solid #EDEBE9;">Port</th>
    <th style="padding:6px 12px;text-align:left;font-weight:600;border-bottom:1px solid #EDEBE9;">Tenant</th>
    <th style="padding:6px 12px;text-align:left;font-weight:600;border-bottom:1px solid #EDEBE9;">File</th>
  </tr></thead><tbody>`
  let lastHost=''
  for(const d of dumps){
    let dtDisplay=d.datetime
    const dtm=d.datetime.match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/)
    if(dtm)dtDisplay=`${dtm[1]}-${dtm[2]}-${dtm[3]} ${dtm[4]}:${dtm[5]}:${dtm[6]}`
    const tenantCell=d.tenant?tag('tag-purple',d.tenant):'<span style="color:#A19F9D;">SYSTEMDB</span>'
    const isIpmm=d.filename.includes('.ipmm.')
    const fileTag=isIpmm?`<span title="${escHtml(d.filename)}" style="font-size:10px;color:#605E5C;font-family:monospace;">${escHtml(d.filename)} ${tag('tag-red','binary')}</span>`:`<span class="mono" style="font-size:10px;color:#605E5C;">${escHtml(d.filename)}</span>`
    if(d.virtualHost!==lastHost){
      lastHost=d.virtualHost
      html+=`<tr><td colspan="6" style="background:#F3F2F1;color:#605E5C;font-size:11px;font-weight:600;padding:5px 12px;border-top:2px solid #EDEBE9;border-bottom:1px solid #EDEBE9;">
        🖥️ ${escHtml(d.virtualHost||'—')}
      </td></tr>`
    }
    html+=`<tr style="cursor:pointer;${isIpmm?'opacity:0.65;':''}" onclick="${isIpmm?`alert('Binary crash dump file (.ipmm.trc) — cannot be displayed as text. Use HDBCFS to analyze this file.')`:`crashDumpOpenTab(${d._idx})`}" oncontextmenu="event.preventDefault();showCrashDumpCtxMenu(${d._idx},event.clientX,event.clientY)" title="${isIpmm?'Binary file — right-click to open in HDBCFS':'Click to view file content'}">
      <td style="padding:5px 12px;border-bottom:1px solid #F3F2F1;"><span class="mono">${escHtml(dtDisplay)}</span></td>
      <td style="padding:5px 12px;border-bottom:1px solid #F3F2F1;">${tag('tag-cyan',d.serviceName)}</td>
      <td style="padding:5px 12px;border-bottom:1px solid #F3F2F1;"><span class="mono">${escHtml(d.virtualHost)}</span></td>
      <td style="padding:5px 12px;border-bottom:1px solid #F3F2F1;"><code>${escHtml(d.port)}</code></td>
      <td style="padding:5px 12px;border-bottom:1px solid #F3F2F1;">${tenantCell}</td>
      <td style="padding:5px 12px;border-bottom:1px solid #F3F2F1;">${fileTag}</td>
    </tr>`
  }
  html+=`</tbody></table></div></div>`
  return html
}

function crashTabSwitch(id){
  const tabBar=document.getElementById('crash-tabbar')
  const tabContent=document.getElementById('crash-tabcontent')
  if(!tabBar||!tabContent)return
  tabBar.querySelectorAll('button[data-crashid]').forEach(b=>{
    const a=b.dataset.crashid===id
    b.style.color=a?'#0078D4':'#605E5C';b.style.borderBottom=a?'2px solid #0078D4':'2px solid transparent'
    b.style.fontWeight=a?'600':'normal';b.style.background=a?'#EFF6FC':'transparent'
  })
  tabContent.querySelectorAll('[data-crashpanel]').forEach(p=>p.style.display='none')
  const active=tabContent.querySelector(`[data-crashpanel="${id}"]`)
  if(active)active.style.display='block'
}

async function crashDumpOpenTab(idx){
  const d=crashDumpHandles[parseInt(idx)]
  if(!d)return
  const tabId='crash-dump-'+idx
  const tabBar=document.getElementById('crash-tabbar')
  const tabContent=document.getElementById('crash-tabcontent')
  if(!tabBar||!tabContent)return
  if(tabBar.querySelector(`[data-crashid="${tabId}"]`)){crashTabSwitch(tabId);return}
  let dtDisplay=d.datetime
  const dtm=d.datetime.match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/)
  if(dtm)dtDisplay=`${dtm[2]}-${dtm[3]} ${dtm[4]}:${dtm[5]}`
  const label=`${d.serviceName} · ${dtDisplay}`
  const btn=document.createElement('button')
  btn.dataset.crashid=tabId
  btn.style.cssText='display:inline-flex;align-items:center;gap:6px;height:36px;padding:0 10px 0 14px;border:none;border-bottom:2px solid transparent;background:transparent;font-family:inherit;font-size:11px;color:#605E5C;cursor:pointer;white-space:nowrap;max-width:280px;'
  const labelSpan=document.createElement('span');labelSpan.title=d.filename;labelSpan.style.cssText='overflow:hidden;text-overflow:ellipsis;';labelSpan.textContent=label
  const closeBtn=document.createElement('span');closeBtn.textContent='×';closeBtn.style.cssText='font-size:14px;line-height:1;opacity:0.5;padding:0 2px;'
  closeBtn.onclick=(e)=>{e.stopPropagation();btn.remove();const pnl=tabContent.querySelector(`[data-crashpanel="${tabId}"]`);if(pnl)pnl.remove();const fb=tabBar.querySelector('button[data-crashid="overview"]');if(fb)fb.click()}
  btn.appendChild(labelSpan);btn.appendChild(closeBtn);btn.onclick=()=>crashTabSwitch(tabId);tabBar.appendChild(btn)
  const panel=document.createElement('div');panel.dataset.crashpanel=tabId;panel.style.cssText='display:none;overflow-y:auto;height:100%;'
  panel.innerHTML='<div style="padding:16px;color:#A19F9D;font-size:12px;">Loading…</div>'
  tabContent.appendChild(panel);crashTabSwitch(tabId)
  const relPath=(loadedFolderName?loadedFolderName+'/':'')+
                (d.scannedPath?d.scannedPath+'/':'')+d.filename
  try{
    const file=await d.handle.getFile()
    const text=await file.text()
    panel.innerHTML=_rteDumpPathBarHtml(relPath)+renderRteDumpFileContent(text,d.filename)
  }catch(e){
    const isPermission=e.name==='NotFoundError'||e.name==='NotAllowedError'||e.name==='SecurityError'
    const msg=isPermission?`Could not read <strong>${escHtml(d.filename)}</strong> — the browser lost access to the directory.`:`Error: ${escHtml(String(e))}`
    panel.innerHTML=`<div style="padding:16px;"><div class="not-found-msg" style="flex-direction:column;align-items:flex-start;gap:8px;"><span class="nf-icon">⚠️</span><span style="line-height:1.6;">${msg}</span></div></div>`
  }
}

function showCrashDumpCtxMenu(idx,x,y){
  _crashCtxIdx=idx
  const m=document.getElementById('crash-ctx-menu')
  m.style.display='block';m.style.left=x+'px';m.style.top=y+'px'
  requestAnimationFrame(()=>{const r=m.getBoundingClientRect();if(r.right>window.innerWidth)m.style.left=(x-r.width)+'px';if(r.bottom>window.innerHeight)m.style.top=(y-r.height)+'px'})
}
function hideCrashDumpCtxMenu(){
  const m=document.getElementById('crash-ctx-menu');if(m)m.style.display='none';_crashCtxIdx=null
}
async function crashDumpOpenInHdbcfs(){
  const idx=_crashCtxIdx;hideCrashDumpCtxMenu()
  const d=crashDumpHandles[idx]
  if(!d)return
  const path=d.handle?._path
  if(!path)return
  const invoke=window.__TAURI__?.core?.invoke
  if(invoke){
    invoke('open_external_url',{url:'https://hdbcfs.me.sap.corp/app'}).catch(()=>{})
  }
  try{await navigator.clipboard.writeText(path)}catch(_){}
  const t=document.createElement('div')
  t.textContent='📋 File path copied — paste into HDBCFS'
  t.style.cssText='position:fixed;bottom:24px;right:24px;background:#323130;color:#fff;padding:9px 16px;border-radius:3px;font-size:12px;z-index:99999;pointer-events:none;opacity:1;transition:opacity 0.4s;'
  document.body.appendChild(t)
  setTimeout(()=>{t.style.opacity='0';setTimeout(()=>t.remove(),400)},2800)
}

// ============================================================
// STATE + APP LOGIC
// ============================================================
// ── Multi-FSID Session Management ─────────────────────────────────────────
const FSID_COLORS = ['#0078D4','#107C10','#D83B01','#8764B8','#038387','#CA5010','#0099BC','#7A7574']
let fsidSessions = []       // [{id, label, color, captureInfo, loadedFiles, loadedFolderName, versionHistoryHandle, configFileHandles, configRefHandles, configRefData, telemetryHandle, nsHistoryHandles, rteDumpHandles, rteDumpScannedPaths, topoData}]
const HANA_INI_FILES=['global.ini','indexserver.ini','nameserver.ini','daemon.ini','webdispatcher.ini',
  'xsengine.ini','esserver.ini','dpserver.ini','statisticsserver.ini','xscontroller.ini',
  'preprocessor.ini','scriptserver.ini','compileserver.ini','rowstoremerger.ini',
  'alertserver.ini','sapcontrol.ini','executor.ini','mergedog.ini','pythonsupport.ini',
  'backint.ini','traceanalyzer.ini','hdbalert.ini','auditlog.ini','inifile_checker.ini']
let activeFsidId = null     // id of the currently viewed session
let activePanel  = null     // 'topology' | 'versionhistory' | ... for the active session
window._hanaLensSettings = { navColorGroups: [], recentPaths: [], bookmarkPaths: [], customFilters: [], filesystemReference: '', reports: [], documents: [], aiPrompts: [], traceInitLoadMB: 100, rteDumpMaxMB: 100, messagesInitLoadMB: 10 }
window._hsiNavCounts = {}
let traceExplState = null   // {sid, serverIdx, stack:[{name,handle}], entries:[...]}
let _lastPickedHandle = null  // last FileSystemHandle used in any picker — passed as startIn
let _traceCopyPath = ''       // full path of the currently open trace file, for breadcrumb copy btn

function traceCopyBreadcrumbPath(btn){
  if(!_traceCopyPath)return
  navigator.clipboard.writeText(_traceCopyPath).then(()=>{
    const prev=btn.textContent
    btn.textContent='✓'
    btn.style.color='#107C10'
    setTimeout(()=>{btn.textContent=prev;btn.style.color=''},1200)
  }).catch(()=>{})
}

// ── ctx-menu state ─────────────────────────────────────────────────────────
let ctxTargetId = null
let _rteCtxIdx = null
let _crashCtxIdx = null

// ── back-compat: these globals point into the active session ───────────────
function sess(id){ return fsidSessions.find(s=>s.id===id)||null }
function activeSess(){ return sess(activeFsidId) }

// keep old global names as getters so all existing render/parse code works unchanged
function get_loadedFiles(){ const s=activeSess(); return s?s.loadedFiles:{} }
function get_loadedFolderName(){ const s=activeSess(); return s?s.loadedFolderName:'' }
function get_rteDumpHandles(){ const s=activeSess(); return s?s.rteDumpHandles:[] }
function get_rteDumpScannedPaths(){ const s=activeSess(); return s?s.rteDumpScannedPaths:[] }
// topoData still used by canvas resize handler — proxy through active session
Object.defineProperty(window,'topoData',{get(){const s=activeSess();return s?s.topoData:null},set(v){const s=activeSess();if(s)s.topoData=v}})
// legacy: loadedFolderName referenced in rteDumpOpenTab for path-length calc
Object.defineProperty(window,'loadedFolderName',{get(){return get_loadedFolderName()},set(v){const s=activeSess();if(s)s.loadedFolderName=v}})
Object.defineProperty(window,'loadedFiles',{get(){return get_loadedFiles()},set(v){const s=activeSess();if(s)s.loadedFiles=v}})
Object.defineProperty(window,'rteDumpHandles',{get(){return get_rteDumpHandles()},set(v){const s=activeSess();if(s)s.rteDumpHandles=v}})
Object.defineProperty(window,'rteDumpScannedPaths',{get(){return get_rteDumpScannedPaths()},set(v){const s=activeSess();if(s)s.rteDumpScannedPaths=v}})
Object.defineProperty(window,'crashDumpHandles',{get(){const s=activeSess();return s?s.crashDumpHandles:[]},set(v){const s=activeSess();if(s)s.crashDumpHandles=v}})
// legacy panel-key vars used in activateNav
Object.defineProperty(window,'versionHistoryHandle',{get(){const s=activeSess();return s?s.versionHistoryHandle:null},set(v){const s=activeSess();if(s)s.versionHistoryHandle=v}})
Object.defineProperty(window,'configFileHandles',{get(){const s=activeSess();return s?s.configFileHandles:[]},set(v){const s=activeSess();if(s)s.configFileHandles=v}})
Object.defineProperty(window,'configRefHandles',{get(){const s=activeSess();return s?s.configRefHandles:{}},set(v){const s=activeSess();if(s)s.configRefHandles=v}})
Object.defineProperty(window,'configRefData',{get(){const s=activeSess();return s?s.configRefData:{}},set(v){const s=activeSess();if(s)s.configRefData=v}})
Object.defineProperty(window,'telemetryHandle',{get(){const s=activeSess();return s?s.telemetryHandle:null},set(v){const s=activeSess();if(s)s.telemetryHandle=v}})
Object.defineProperty(window,'nsHistoryHandles',{get(){const s=activeSess();return s?s.nsHistoryHandles:[]},set(v){const s=activeSess();if(s)s.nsHistoryHandles=v}})

function newSessionId(){ return 'fsid-'+(Date.now()%1e9)+'-'+Math.floor(Math.random()*9999) }
// topoData is now a property on each session (defined via Object.defineProperty above)

async function loadSmartFolder(){
  let dirHandle
  try{
    dirHandle=await window.showDirectoryPicker({mode:'read',id:'load-smart',...(_lastPickedHandle?{startIn:_lastPickedHandle}:{})})
  }catch(e){if(e.name!=='AbortError')alert('Error: '+e.message);return}
  _lastPickedHandle=dirHandle
  const n=dirHandle.name.toLowerCase()
  if(n.startsWith('hsi_nettest')){await loadHSIFolder(dirHandle);return}
  if(n.startsWith('hsi_')){await loadHSIFolder(dirHandle);return}
  if(n.startsWith('fullsysteminfodump_')){await loadFSIDFolder(dirHandle);return}
  showLoadTypeDialog(dirHandle)
}

function showLoadTypeDialog(dirHandle){
  const existing=document.getElementById('load-type-overlay')
  if(existing)existing.remove()
  const overlay=document.createElement('div')
  overlay.id='load-type-overlay'
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,0.35);z-index:9999;display:flex;align-items:center;justify-content:center;'
  const bs='display:block;width:100%;padding:9px 14px;text-align:left;background:#F3F2F1;border:1px solid #EDEBE9;border-radius:2px;font-family:inherit;font-size:13px;color:#323130;cursor:pointer;margin-bottom:6px;transition:background 0.1s;'
  const dlg=document.createElement('div')
  dlg.style.cssText='background:#fff;border-radius:4px;padding:24px 28px;max-width:400px;width:90%;box-shadow:0 8px 32px rgba(0,0,0,0.22);font-family:inherit;'
  dlg.innerHTML=
    `<div style="font-size:14px;font-weight:600;color:#323130;margin-bottom:6px;">Dump type not recognized</div>`+
    `<div style="font-size:12px;color:#605E5C;margin-bottom:18px;word-break:break-all;">"${escHtml(dirHandle.name)}"<br><br>Please select the type:</div>`+
    `<button data-action="hsi"     style="${bs}">🗂️ &nbsp;<strong>HSI</strong></button>`+
    `<button data-action="hsi"     style="${bs}">🌐 &nbsp;<strong>HSI_NETTEST</strong></button>`+
    `<button data-action="fsid"    style="${bs}">📦 &nbsp;<strong>FSID</strong> – Tenant</button>`+
    `<button data-action="fsid"    style="${bs}">📦 &nbsp;<strong>FSID</strong> – SYSTEMDB</button>`+
    `<div style="text-align:right;margin-top:10px;"><button data-action="cancel" style="padding:6px 16px;background:#fff;border:1px solid #C8C6C4;border-radius:2px;font-family:inherit;font-size:12px;cursor:pointer;">Cancel</button></div>`
  overlay.appendChild(dlg)
  document.body.appendChild(overlay)
  const close=()=>overlay.remove()
  overlay.addEventListener('click',e=>{if(e.target===overlay)close()})
  dlg.querySelectorAll('button[data-action]').forEach(btn=>{
    btn.addEventListener('mouseenter',()=>{if(btn.dataset.action!=='cancel')btn.style.background='#EDEBE9'})
    btn.addEventListener('mouseleave',()=>{if(btn.dataset.action!=='cancel')btn.style.background='#F3F2F1'})
    btn.addEventListener('click',async()=>{
      close()
      if(btn.dataset.action==='hsi')await loadHSIFolder(dirHandle)
      else if(btn.dataset.action==='fsid')await loadFSIDFolder(dirHandle)
    })
  })
}

async function loadFSIDFolder(existingHandle){
  try{
    const dirHandle=existingHandle||await window.showDirectoryPicker({mode:'read',id:'load-fsid',...(_lastPickedHandle?{startIn:_lastPickedHandle}:{})})
    _lastPickedHandle=dirHandle
    try{_trackRecentPath(dirHandle._path)}catch(e){}
    const sid=newSessionId()
    const color=FSID_COLORS[fsidSessions.length%FSID_COLORS.length]
    const s={
      id:sid, label:dirHandle.name, color, captureInfo:'',
      loadedFiles:{}, loadedFolderName:dirHandle.name,
      versionHistoryHandle:null, configDirHandle:null, _configScanned:false, configFileHandles:[], configRefHandles:{}, configRefData:{},
      telemetryHandle:null, nsHistoryHandles:[], availabilityHandles:[], rteDumpHandles:[], rteDumpScannedPaths:[], rteDumpHdbFound:false, crashDumpHandles:[],
      hostsFileHandle:null,
      topoData:null, traceExplorerData:null
    }
    activeFsidId=sid
    fsidSessions.push(s)
    renderNavTree() // early render — gives immediate visual feedback before deep scanning
    // switch proxy to new session before any reads
    for await(const[name,handle]of dirHandle.entries()){if(handle.kind==='file')s.loadedFiles[name.toLowerCase()]=handle}
    // Eagerly parse topology.txt → version + OS info available for AI Prompt placeholders
    if(s.loadedFiles['topology.txt']){
      try{const t=await(await s.loadedFiles['topology.txt'].getFile()).text();s.topoData=parseTopology(t)}catch(e){}
    }
    try{
      const sys=await dirHandle.getDirectoryHandle('SYS')
      const global=await sys.getDirectoryHandle('global')
      const hdb=await global.getDirectoryHandle('hdb')
      try{s.versionHistoryHandle=await hdb.getFileHandle('versionhistory.csv')}catch(e){s.versionHistoryHandle=null}
      // Version fallback from versionhistory.csv when topology.txt has no build_version
      if(s.versionHistoryHandle&&!s.topoData?.hanaVersion&&!s.topoData?.hosts?.[0]?.machineMetadata?.['build_version']){
        try{
          const vht=await(await s.versionHistoryHandle.getFile()).text()
          const vhls=vht.trim().split('\n').filter(l=>l.trim())
          if(vhls.length>=2){const p=vhls[vhls.length-1].split(';');if(p.length>=2)s._vhVersion=p[1].trim()}
        }catch(e){}
      }
      try{
        const custom=await hdb.getDirectoryHandle('custom')
        s.configDirHandle=await custom.getDirectoryHandle('config')
      }catch(e){}
      try{
        const exe=await sys.getDirectoryHandle('exe')
        const hdbExe=await exe.getDirectoryHandle('hdb')
        const refConfig=await hdbExe.getDirectoryHandle('config')
        const _rf=new Set()
        try{for await(const[name,handle]of refConfig.entries()){if(handle.kind==='file'&&name.endsWith('.ini')){s.configRefHandles[name]=handle;_rf.add(name)}}}catch(e){}
        for(const fn of HANA_INI_FILES){if(!_rf.has(fn)){try{s.configRefHandles[fn]=await refConfig.getFileHandle(fn)}catch(e){}}}
      }catch(e){}
    }catch(e){}
    try{const etcDir=await dirHandle.getDirectoryHandle('etc');s.hostsFileHandle=await etcDir.getFileHandle('hosts')}catch(e){}
    s.telemetryHandle=s.loadedFiles['telemetrydata.csv']||null
    try{
      for await(const[n1,h1]of dirHandle.entries()){
        if(h1.kind!=='directory'||!/^HDB\d\d$/.test(n1))continue
        for await(const[n2,h2]of h1.entries()){
          if(h2.kind!=='directory')continue
          try{
            const trace=await h2.getDirectoryHandle('trace')
            try{const fh=await trace.getFileHandle('nameserver_history.trc');s.nsHistoryHandles.push({hostName:n2,handle:fh})}catch(e){}
            for await(const[fn,fh2]of trace.entries()){if(fh2.kind==='file'&&fn.startsWith('system_availability_')&&fn.endsWith('.trc')){s.availabilityHandles.push({hostName:n2,handle:fh2});break}}
          }catch(e){}
        }
      }
      s.nsHistoryHandles.sort((a,b)=>a.hostName.localeCompare(b.hostName))
      s.availabilityHandles.sort((a,b)=>a.hostName.localeCompare(b.hostName))
    }catch(e){s.nsHistoryHandles=[];s.availabilityHandles=[]}
    try{
      for await(const[n1,h1]of dirHandle.entries()){
        if(h1.kind!=='directory'||!/^HDB\d\d$/.test(n1))continue
        s.rteDumpHdbFound=true
        for await(const[n2,h2]of h1.entries()){
          if(h2.kind!=='directory')continue
          try{
            const trace=await h2.getDirectoryHandle('trace')
            const tracePath=`${n1}/${n2}/trace`
            let foundHere=false
            for await(const[fname,fh]of trace.entries()){
              if(fh.kind==='file'&&fname.includes('.rtedump.')){
                const parsed=parseRteDumpFilename(fname)
                if(parsed){s.rteDumpHandles.push({...parsed,handle:fh,scannedPath:tracePath});foundHere=true}
              } else if(fh.kind==='file'&&fname.includes('.crashdump.')){
                const parsed=parseCrashDumpFilename(fname)
                if(parsed)s.crashDumpHandles.push({...parsed,handle:fh,scannedPath:tracePath})
              } else if(fh.kind==='directory'&&fname.startsWith('DB_')){
                const tenantTracePath=`${tracePath}/${fname}`
                let foundTenant=false
                try{
                  for await(const[tf,th]of fh.entries()){
                    if(th.kind==='file'&&tf.includes('.rtedump.')){
                      const parsed=parseRteDumpFilename(tf)
                      if(parsed){s.rteDumpHandles.push({...parsed,handle:th,tenant:fname.replace(/^DB_/,''),scannedPath:tenantTracePath});foundTenant=true}
                    } else if(th.kind==='file'&&tf.includes('.crashdump.')){
                      const parsed=parseCrashDumpFilename(tf)
                      if(parsed)s.crashDumpHandles.push({...parsed,handle:th,tenant:fname.replace(/^DB_/,''),scannedPath:tenantTracePath})
                    }
                  }
                }catch(e){}
                if(foundTenant)s.rteDumpScannedPaths.push(tenantTracePath)
              }
            }
            if(foundHere)s.rteDumpScannedPaths.push(tracePath)
          }catch(e){}
        }
      }
      s.rteDumpScannedPaths=[...new Set(s.rteDumpScannedPaths)]
      s.rteDumpHandles.sort((a,b)=>{
        const host=a.virtualHost.localeCompare(b.virtualHost)
        if(host!==0)return host
        const svc=a.serviceName.localeCompare(b.serviceName)
        if(svc!==0)return svc
        return b.datetime.localeCompare(a.datetime)
      })
      s.rteDumpHandles.forEach((d,i)=>d._idx=i)
      s.crashDumpHandles.sort((a,b)=>{const h=a.virtualHost.localeCompare(b.virtualHost);if(h!==0)return h;const sv=a.serviceName.localeCompare(b.serviceName);if(sv!==0)return sv;return b.datetime.localeCompare(a.datetime)})
      s.crashDumpHandles.forEach((d,i)=>d._idx=i)
    }catch(e){s.rteDumpHandles=[]}
    // parse capture info from log.txt
    try{
      const logHandle=s.loadedFiles['log.txt']
      if(logHandle){
        const logFile=await logHandle.getFile()
        const logText=await logFile.text()
        const lines=logText.split('\n')
        const writingLine=lines.find(l=>l.trim().startsWith('Writing to file'))
        if(writingLine){
          const m=writingLine.match(/fullsysteminfodump_[^_]+_[^_]+_(.+?)_(\d{4})_(\d{2})_(\d{2})_(\d{2})_(\d{2})_(\d{2})\.(zip|tar)/)
          if(m){
            const server=m[1]
            const dt=`${m[2]}-${m[3]}-${m[4]} ${m[5]}:${m[6]}:${m[7]} UTC`
            s.captureInfo=`captured on ${server} at ${dt}`
          }
        }
      }
    }catch(e){}
    // trace explorer: server dirs in HDB<instance>
    try{
      for await(const[n1,h1]of dirHandle.entries()){
        if(h1.kind!=='directory'||!/^HDB\d\d$/.test(n1))continue
        const servers=[]
        for await(const[n2,h2]of h1.entries()){if(h2.kind==='directory')servers.push({name:n2,handle:h2})}
        servers.sort((a,b)=>a.name.localeCompare(b.name))
        if(servers.length){s.traceExplorerData={instanceDir:n1,servers};break}
      }
    }catch(e){}
    // reset rtedumps panel so it rebuilds with new FSID data
    document.getElementById('panel-rtedumps').innerHTML=''
    document.getElementById('panel-crashdumps').innerHTML=''
    renderNavTree()
    activateNavItem(sid,'topology')
  }catch(err){if(err.name!=='AbortError')alert('Error loading folder: '+err.message)}
}

function _autoSaveSettings(){
  invoke('write_settings',{content:JSON.stringify(window._hanaLensSettings,null,2)}).catch(e=>console.warn('[HANA-Lens] auto-save failed:',e))
}

function _rptSlug(title){
  return (title||'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'')
}

function _initAutoSaveOnClose(){
  // Listen for the Tauri close-requested event and flush settings before the window dies.
  // Uses the low-level event API which works without extra capabilities.
  const listen=window.__TAURI__?.event?.listen
  if(typeof listen==='function'){
    listen('tauri://close-requested',async()=>{
      try{ await invoke('write_settings',{content:JSON.stringify(window._hanaLensSettings,null,2)}) }catch(e){}
      // Let Tauri close the window — we cannot call destroy() here without window capability,
      // so we emit a confirm-close back, or simply rely on the event listener completing.
      window.__TAURI__?.window?.getCurrentWindow?.()?.destroy?.().catch?.(()=>{})
    }).catch(()=>{})
  }
  // Fallback: beforeunload (best-effort)
  window.addEventListener('beforeunload',()=>{
    try{ invoke('write_settings',{content:JSON.stringify(window._hanaLensSettings,null,2)}) }catch(e){}
  })
}

// ── Update check ──────────────────────────────────────────────────────────
function _checkForUpdates(){
  invoke('check_for_updates')
    .then(tag=>{
      if(!tag)return
      const latest=tag.replace(/^v/,'').replace(/\./g,'_')
      if(latest<=APP_VERSION)return
      const bar=document.createElement('div')
      bar.id='update-banner'
      bar.style.cssText='background:#FFF4CE;color:#323130;font-size:12px;font-weight:500;text-align:center;padding:5px 16px;border-bottom:1px solid #FFD335;flex-shrink:0;'
      bar.innerHTML='🆕 New version available: <strong>'+latest.replace(/_/g,'.')+'</strong> &nbsp;–&nbsp; <a href="https://github.tools.sap/D055116/HANA-Lens/releases/latest" style="color:#0078D4;text-decoration:underline;">Download on GitHub</a>'
      const app=document.getElementById('app')
      if(app)app.insertBefore(bar,app.firstChild)
    })
    .catch(()=>{})
}

// ── DOMContentLoaded ──────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded',()=>{
  // SAP Horizon is the only theme
  document.body.classList.add('sap-theme')
  // ── Async boot: load settings, migrate filters + fs-reference from files (once), then init UI
  ;(async()=>{
    try{
      const txt=await invoke('read_settings')
      if(txt){try{window._hanaLensSettings=JSON.parse(txt)}catch(e){}}
    }catch(e){}
    const s=window._hanaLensSettings
    let needsSave=false
    // Migration: import filter presets from txt files on first run
    if(s.customFilters===undefined){
      try{
        const presets=await invoke('read_filter_files')
        s.customFilters=(presets||[]).map(p=>({name:p.name,content:p.content}))
      }catch(e){s.customFilters=[]}
      needsSave=true
    }
    // Migration: import filesystem_reference.txt on first run
    if(s.filesystemReference===undefined){
      try{s.filesystemReference=await invoke('read_fs_reference')||''}
      catch(e){s.filesystemReference=''}
      needsSave=true
    }
    // Load individual report files (primary source of truth); migrate from settings.json if no files exist
    try{
      const _rptFiles=await invoke('list_report_files')
      if(_rptFiles&&_rptFiles.length>0){
        s.reports=_rptFiles.map(f=>{try{const r=JSON.parse(f.content);r._filename=f.filename;return r}catch(e){return null}}).filter(Boolean)
        // Fix duplicate IDs (can occur from old-build duplicate copies)
        const _seenRptIds=new Set()
        for(const rpt of s.reports){
          if(!rpt.id||_seenRptIds.has(rpt.id)){
            rpt.id='rpt-'+Date.now()+'-'+Math.random().toString(36).slice(2,7)
            if(rpt._filename)await invoke('write_report_file',{filename:rpt._filename,content:JSON.stringify({...rpt,_filename:undefined},null,2)}).catch(()=>{})
          }
          _seenRptIds.add(rpt.id)
        }
      } else if(s.reports&&s.reports.length>0){
        for(const rpt of s.reports){
          const slug=_rptSlug(rpt.title);if(!slug)continue
          const fn='hana-lens-report-'+slug+'.json'
          rpt._filename=fn
          await invoke('write_report_file',{filename:fn,content:JSON.stringify({...rpt,_filename:undefined},null,2)}).catch(()=>{})
        }
      }
    }catch(e){}
    // Load individual filter files (primary source of truth); migrate from settings.json if none exist
    try{
      const _filterFiles=await invoke('list_filter_files')
      if(_filterFiles&&_filterFiles.length>0){
        s.customFilters=_filterFiles.map(f=>{try{const r=JSON.parse(f.content);r._filename=f.filename;return r}catch(e){return null}}).filter(Boolean)
      } else if(s.customFilters&&s.customFilters.length>0){
        for(const flt of s.customFilters){
          const slug=_rptSlug(flt.name);if(!slug)continue
          const fn='hana-lens-filter-'+slug+'.json'
          flt._filename=fn
          await invoke('write_filter_file',{filename:fn,content:JSON.stringify({...flt,_filename:undefined},null,2)}).catch(()=>{})
        }
      }
    }catch(e){}
    // Load individual prompt files
    try{
      if(!s.aiPrompts)s.aiPrompts=[]
      const _promptFiles=await invoke('list_prompt_files')
      if(_promptFiles&&_promptFiles.length>0){
        s.aiPrompts=_promptFiles.map(f=>{try{const r=JSON.parse(f.content);r._filename=f.filename;return r}catch(e){return null}}).filter(Boolean)
        const _seenPromptIds=new Set()
        for(const p of s.aiPrompts){
          if(!p.id||_seenPromptIds.has(p.id)){
            p.id='pmt-'+Date.now()+'-'+Math.random().toString(36).slice(2,7)
            if(p._filename)await invoke('write_prompt_file',{filename:p._filename,content:JSON.stringify({...p,_filename:undefined},null,2)}).catch(()=>{})
          }
          _seenPromptIds.add(p.id)
        }
      }
    }catch(e){}
    if(!s.documents)s.documents=[]
    window.BUNDLED_FS_REFERENCE=s.filesystemReference||''
    if(needsSave)invoke('write_settings',{content:JSON.stringify(s,null,2)}).catch(()=>{})
    initNavSettingsUI()
    _checkForUpdates()
  })().catch(()=>{initNavSettingsUI();_checkForUpdates()})
  // Auto-save settings when the window is closed
  _initAutoSaveOnClose()
  // close context menus on outside click (mousedown fires before stopPropagation on child click handlers)
  document.addEventListener('mousedown',(e)=>{
    if(!e.target.closest('#fsid-ctx-menu'))hideFsidCtxMenu()
    if(!e.target.closest('#rte-ctx-menu'))hideRteCtxMenu()
    if(!e.target.closest('#crash-ctx-menu'))hideCrashDumpCtxMenu()
    if(!e.target.closest('#trace-line-ctx-menu'))hideTraceLineCtxMenu()
    if(!e.target.closest('#nav-settings-panel')&&!e.target.closest('#nav-gear-btn'))hideNavSettings()
    if(!e.target.closest('#load-dropdown')&&!e.target.closest('.split-chevron'))hideLoadDropdown()
    if(!e.target.closest('#app-menu-dropdown')&&!e.target.closest('#app-menu-btn'))hideAppMenu()
  })
  document.addEventListener('keydown',(e)=>{
    if(e.key==='Escape'){hideFsidCtxMenu();hideRteCtxMenu();hideCrashDumpCtxMenu();hideTraceLineCtxMenu();hideNavSettings();hideLoadDropdown();hideAppMenu()}
  })
})

// ── Nav Color Group Settings ──────────────────────────────────────────────

function navItemColor(label){
  for(const g of window._hanaLensSettings?.navColorGroups||[]){
    if(g.items?.some(it=>it.toLowerCase()===label.toLowerCase())) return g.color
  }
  return null
}

function hideNavSettings(){
  const p=document.getElementById('nav-settings-panel')
  if(p) p.style.display='none'
}

function toggleNavSettings(anchor){
  const p=document.getElementById('nav-settings-panel')
  if(!p) return
  if(p.style.display==='none'||!p.style.display){
    const btn=anchor||document.getElementById('nav-gear-btn')
    if(!btn) return
    const rect=btn.getBoundingClientRect()
    p.style.top=(rect.bottom+2)+'px'
    if(btn.id==='app-menu-btn'){
      p.style.left='auto'
      p.style.right=(window.innerWidth-rect.right)+'px'
    } else {
      p.style.right=''
      p.style.left=rect.left+'px'
    }
    renderNavSettingsPanel()
    p.style.display='block'
  } else {
    p.style.display='none'
  }
}

function renderNavSettingsPanel(){
  const panel=document.getElementById('nav-settings-panel')
  if(!panel) return
  const groups=window._hanaLensSettings.navColorGroups||[]
  const bookmarks=window._hanaLensSettings.bookmarkPaths||[]
  panel.innerHTML=''

  // ── Color Groups section ──
  const title=document.createElement('div')
  title.style.cssText='font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.5px;color:#605E5C;padding:8px 10px 6px;border-bottom:1px solid #EDEBE9;margin-bottom:6px;'
  title.textContent='Color Groups'
  panel.appendChild(title)

  const list=document.createElement('div')
  list.id='nav-settings-list'
  list.style.cssText='max-height:240px;overflow-y:auto;'
  panel.appendChild(list)

  for(let gi=0; gi<groups.length; gi++){
    list.appendChild(buildGroupRow(gi, groups[gi]))
  }

  const addGroupBtn=document.createElement('button')
  addGroupBtn.textContent='+ Add Color Group'
  addGroupBtn.style.cssText='display:block;width:calc(100% - 20px);margin:4px 10px 6px;height:26px;background:#F3F2F1;border:1px solid #C8C6C4;border-radius:2px;font-size:11px;cursor:pointer;'
  addGroupBtn.onclick=()=>{
    window._hanaLensSettings.navColorGroups.push({name:'New Group',color:'#EFF6FC',items:[]})
    renderNavSettingsPanel()
  }
  panel.appendChild(addGroupBtn)

  // ── Bookmark Paths section ──
  const bkTitle=document.createElement('div')
  bkTitle.style.cssText='font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.5px;color:#605E5C;padding:6px 10px 6px;border-top:1px solid #EDEBE9;border-bottom:1px solid #EDEBE9;margin-bottom:6px;'
  bkTitle.textContent='Bookmark Paths'
  panel.appendChild(bkTitle)

  const bkList=document.createElement('div')
  bkList.style.cssText='max-height:150px;overflow-y:auto;padding:0 8px;'
  panel.appendChild(bkList)

  bookmarks.forEach((bk,bi)=>{
    const row=document.createElement('div')
    row.style.cssText='display:flex;gap:4px;align-items:center;margin-bottom:4px;'
    const nameIn=document.createElement('input')
    nameIn.type='text';nameIn.value=bk.name||'';nameIn.placeholder='Name'
    nameIn.style.cssText='width:80px;height:22px;padding:0 4px;border:1px solid #C8C6C4;border-radius:2px;font-size:11px;'
    nameIn.oninput=e=>bk.name=e.target.value
    const pathIn=document.createElement('input')
    pathIn.type='text';pathIn.value=bk.path||'';pathIn.placeholder='Path (C:\\...)'
    pathIn.style.cssText='flex:1;height:22px;padding:0 4px;border:1px solid #C8C6C4;border-radius:2px;font-size:11px;'
    pathIn.oninput=e=>bk.path=e.target.value
    const delBtn=document.createElement('button')
    delBtn.textContent='✕';delBtn.style.cssText='background:none;border:none;cursor:pointer;font-size:12px;color:#A19F9D;padding:0 2px;'
    delBtn.onclick=()=>{ window._hanaLensSettings.bookmarkPaths.splice(bi,1); renderNavSettingsPanel() }
    row.appendChild(nameIn);row.appendChild(pathIn);row.appendChild(delBtn)
    bkList.appendChild(row)
  })

  const addBkBtn=document.createElement('button')
  addBkBtn.textContent='+ Add Bookmark'
  addBkBtn.style.cssText='display:block;width:calc(100% - 16px);margin:4px 8px 6px;height:26px;background:#F3F2F1;border:1px solid #C8C6C4;border-radius:2px;font-size:11px;cursor:pointer;'
  addBkBtn.onclick=()=>{
    window._hanaLensSettings.bookmarkPaths.push({name:'',path:''})
    renderNavSettingsPanel()
  }
  panel.appendChild(addBkBtn)

  // ── Reports section ──
  const rptTitle=document.createElement('div')
  rptTitle.style.cssText='font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.5px;color:#605E5C;padding:6px 10px 6px;border-top:1px solid #EDEBE9;border-bottom:1px solid #EDEBE9;margin-bottom:6px;'
  rptTitle.textContent='Reports'
  panel.appendChild(rptTitle)

  const reports=window._hanaLensSettings.reports||[]
  const rptList=document.createElement('div')
  rptList.style.cssText='max-height:180px;overflow-y:auto;padding:0 8px;'
  panel.appendChild(rptList)
  reports.forEach((rpt,ri)=>{
    const row=document.createElement('div')
    row.style.cssText='display:flex;gap:4px;align-items:center;margin-bottom:4px;'
    const titleIn=document.createElement('input')
    titleIn.type='text';titleIn.value=rpt.title||'';titleIn.placeholder='Title'
    titleIn.style.cssText='width:90px;height:22px;padding:0 4px;border:1px solid #C8C6C4;border-radius:2px;font-size:11px;'
    titleIn.oninput=e=>rpt.title=e.target.value
    const secIn=document.createElement('input')
    secIn.type='text';secIn.value=(rpt.configSections||[]).join(' ; ');secIn.placeholder='Sections (comma or semicolon separated)'
    secIn.style.cssText='flex:1;height:22px;padding:0 4px;border:1px solid #C8C6C4;border-radius:2px;font-size:11px;'
    secIn.oninput=e=>{ rpt.configSections=e.target.value.split(/[;,]/).map(s=>s.trim()).filter(Boolean) }
    const delBtn=document.createElement('button')
    delBtn.textContent='✕';delBtn.style.cssText='background:none;border:none;cursor:pointer;font-size:12px;color:#A19F9D;padding:0 2px;'
    delBtn.onclick=()=>{ window._hanaLensSettings.reports.splice(ri,1); renderNavSettingsPanel() }
    row.appendChild(titleIn);row.appendChild(secIn);row.appendChild(delBtn)
    rptList.appendChild(row)
  })
  const addRptBtn=document.createElement('button')
  addRptBtn.textContent='+ Add Report'
  addRptBtn.style.cssText='display:block;width:calc(100% - 16px);margin:4px 8px 6px;height:26px;background:#F3F2F1;border:1px solid #C8C6C4;border-radius:2px;font-size:11px;cursor:pointer;'
  addRptBtn.onclick=()=>{
    if(!window._hanaLensSettings.reports) window._hanaLensSettings.reports=[]
    window._hanaLensSettings.reports.push({id:'rpt-'+Date.now(),title:'',configSections:[],traceGroups:[]})
    renderNavSettingsPanel()
  }
  panel.appendChild(addRptBtn)

  // ── Settings file path info ──
  const pathInfo=document.createElement('div')
  pathInfo.style.cssText='padding:4px 10px;font-size:10px;color:#A19F9D;border-top:1px solid #EDEBE9;word-break:break-all;'
  pathInfo.textContent='Settings: …'
  panel.appendChild(pathInfo)
  invoke('get_settings_path').then(p=>{ pathInfo.textContent='Settings: '+p }).catch(()=>{})

  // ── Save button ──
  const footer=document.createElement('div')
  footer.style.cssText='display:flex;gap:6px;padding:6px 10px;border-top:1px solid #EDEBE9;'
  const saveBtn=document.createElement('button')
  saveBtn.textContent='💾 Save'
  saveBtn.style.cssText='flex:1;height:26px;background:#107C10;color:#fff;border:none;border-radius:2px;font-size:11px;cursor:pointer;font-weight:600;'
  saveBtn.onclick=saveNavSettings
  footer.appendChild(saveBtn)
  panel.appendChild(footer)
}

function _rebuildSettingsUI(){
  const mp=document.getElementById('panel-settings')
  if(mp&&mp.classList.contains('active')) showSettingsPanel()
  else renderNavSettingsPanel()
}
function buildGroupRow(gi, g){  const row=document.createElement('div')
  row.style.cssText='background:#FAFAFA;border:1px solid #EDEBE9;border-radius:3px;padding:6px 8px;margin:0 8px 6px;'

  // Header row: color + name + delete
  const hdr=document.createElement('div')
  hdr.style.cssText='display:flex;align-items:center;gap:6px;margin-bottom:4px;'

  const colorPicker=document.createElement('input')
  colorPicker.type='color'
  colorPicker.value=g.color||'#EFF6FC'
  colorPicker.style.cssText='width:26px;height:22px;padding:0;border:1px solid #C8C6C4;border-radius:2px;cursor:pointer;'
  colorPicker.oninput=(e)=>{ g.color=e.target.value }
  colorPicker.onchange=()=>{ _autoSaveSettings() }

  const nameInput=document.createElement('input')
  nameInput.type='text'
  nameInput.value=g.name||''
  nameInput.placeholder='Group name'
  nameInput.style.cssText='flex:1;height:22px;padding:0 4px;border:1px solid #C8C6C4;border-radius:2px;font-size:11px;'
  nameInput.oninput=(e)=>{ g.name=e.target.value }
  nameInput.onchange=()=>{ _autoSaveSettings() }

  const delBtn=document.createElement('button')
  delBtn.textContent='✕'
  delBtn.title='Remove group'
  delBtn.style.cssText='background:none;border:none;cursor:pointer;font-size:12px;color:#A19F9D;padding:0 2px;'
  delBtn.onclick=()=>{
    window._hanaLensSettings.navColorGroups.splice(gi,1)
    _rebuildSettingsUI()
    _autoSaveSettings()
  }

  hdr.appendChild(colorPicker)
  hdr.appendChild(nameInput)
  hdr.appendChild(delBtn)
  row.appendChild(hdr)

  // Items list
  const itemsList=document.createElement('div')
  itemsList.style.cssText='display:flex;flex-wrap:wrap;gap:3px;margin-bottom:4px;min-height:6px;'
  ;(g.items||[]).forEach((item,ii)=>{
    const chip=document.createElement('span')
    chip.style.cssText=`background:${g.color||'#EFF6FC'};border:1px solid #C8C6C4;border-radius:10px;font-size:10px;padding:1px 6px;display:inline-flex;align-items:center;gap:3px;`
    chip.innerHTML=`${escHtml(item)} <button style="background:none;border:none;cursor:pointer;font-size:9px;color:#605E5C;padding:0;" title="Remove item">✕</button>`
    chip.querySelector('button').onclick=()=>{ g.items.splice(ii,1); _rebuildSettingsUI(); _autoSaveSettings() }
    itemsList.appendChild(chip)
  })
  row.appendChild(itemsList)

  // Add item input
  const addRow=document.createElement('div')
  addRow.style.cssText='display:flex;gap:4px;'
  const itemInput=document.createElement('input')
  itemInput.type='text'
  itemInput.placeholder='Add nav item name…'
  itemInput.style.cssText='flex:1;height:22px;padding:0 4px;border:1px solid #C8C6C4;border-radius:2px;font-size:11px;'
  const addItemBtn=document.createElement('button')
  addItemBtn.textContent='+'
  addItemBtn.style.cssText='width:24px;height:22px;background:#F3F2F1;border:1px solid #C8C6C4;border-radius:2px;font-size:14px;cursor:pointer;line-height:1;'
  const doAdd=()=>{
    const v=itemInput.value.trim()
    if(!v) return
    if(!g.items) g.items=[]
    g.items.push(v)
    _rebuildSettingsUI()
    _autoSaveSettings()
  }
  addItemBtn.onclick=doAdd
  itemInput.addEventListener('keydown',(e)=>{ if(e.key==='Enter'){e.preventDefault();doAdd()} })
  addRow.appendChild(itemInput)
  addRow.appendChild(addItemBtn)
  row.appendChild(addRow)

  return row
}

async function saveNavSettings(){
  try{
    await invoke('write_settings',{content:JSON.stringify(window._hanaLensSettings,null,2)})
  }catch(e){
    console.error('saveNavSettings failed',e)
  }
  hideNavSettings()
  renderNavTree()
}

function initNavSettingsUI(){
  // Set version in topbar
  const verEl=document.getElementById('app-ver')
  if(verEl) verEl.textContent='v.'+APP_VERSION
}

// ── Load Dropdown (Recent paths + Bookmarks for load buttons) ────────────

function _trackRecentPath(path){
  if(!path) return
  const s=window._hanaLensSettings
  if(!s||typeof s!=='object') return
  if(!Array.isArray(s.recentPaths)) s.recentPaths=[]
  const idx=s.recentPaths.indexOf(path);if(idx!==-1)s.recentPaths.splice(idx,1)
  s.recentPaths.unshift(path);if(s.recentPaths.length>20)s.recentPaths.length=20
  invoke('write_settings',{content:JSON.stringify(s,null,2)}).catch(e=>console.warn('[HANA-Lens] write_settings failed:',e))
}

let _loadDropdownMode=null
function hideLoadDropdown(){
  const d=document.getElementById('load-dropdown')
  if(d)d.style.display='none'
  _loadDropdownMode=null
}

function hideAppMenu(){
  const d=document.getElementById('app-menu-dropdown')
  if(d)d.style.display='none'
}
function toggleAppMenu(btn){
  const d=document.getElementById('app-menu-dropdown')
  if(!d)return
  if(d.style.display==='block'){hideAppMenu();return}
  hideLoadDropdown();hideNavSettings()
  const rect=btn.getBoundingClientRect()
  d.innerHTML=
    `<div class="ctx-item" id="_amSettings">&#9881; Settings</div>`+
    `<div class="ctx-item" id="_amTzConv">&#127758; Time Zone Converter</div>`+
    `<div style="border-top:1px solid #EDEBE9;margin:4px 0;"></div>`+
    `<div class="ctx-item" id="_amKba">&#128203; KBA 3771222</div>`+
    `<div style="border-top:1px solid #EDEBE9;margin:4px 0;"></div>`+
    `<div class="ctx-item" id="_amBug">&#128027; Report a Bug</div>`+
    `<div class="ctx-item" id="_amFeature">&#128161; Feature Request</div>`
  document.getElementById('_amSettings').onclick=(e)=>{
    e.stopPropagation()
    hideAppMenu()
    showSettingsPanel()
  }
  document.getElementById('_amTzConv').onclick=(e)=>{
    e.stopPropagation()
    hideAppMenu()
    showTimezoneConverter()
  }
  document.getElementById('_amKba').onclick=(e)=>{
    e.stopPropagation()
    hideAppMenu()
    invoke('open_external_url',{url:'https://me.sap.com/notes/3771222'}).catch(()=>{})
  }
  document.getElementById('_amBug').onclick=(e)=>{
    e.stopPropagation()
    hideAppMenu()
    invoke('open_external_url',{url:'https://github.tools.sap/D055116/HANA-Lens/issues/new?labels=bug&title=Bug+(v'+APP_VERSION+'):+'}).catch(()=>{})
  }
  document.getElementById('_amFeature').onclick=(e)=>{
    e.stopPropagation()
    hideAppMenu()
    invoke('open_external_url',{url:'https://github.tools.sap/D055116/HANA-Lens/issues/new?labels=enhancement&title=Feature+Request:+'}).catch(()=>{})
  }
  d.style.right=(window.innerWidth-rect.right)+'px'
  d.style.left='auto'
  d.style.top=(rect.bottom+2)+'px'
  d.style.display='block'
}

async function saveSettingsFull(statusEl){
  try{
    const reports=window._hanaLensSettings.reports||[]
    // Get currently stored report files to detect deletions
    let existingFiles=[]
    try{existingFiles=(await invoke('list_report_files')||[]).map(f=>f.filename)}catch(e){}
    // Write individual file for each report with a non-empty title
    const writtenFiles=new Set()
    for(const rpt of reports){
      if(!rpt.title)continue
      const slug=_rptSlug(rpt.title);if(!slug)continue
      let fn='hana-lens-report-'+slug+'.json'
      let n=2
      while(writtenFiles.has(fn)){fn='hana-lens-report-'+slug+n+'.json';n++}
      writtenFiles.add(fn)
      rpt._filename=fn
      await invoke('write_report_file',{filename:fn,content:JSON.stringify({...rpt,_filename:undefined},null,2)})
    }
    // Delete files for reports that were removed
    for(const f of existingFiles){
      if(!writtenFiles.has(f))await invoke('delete_report_file',{filename:f}).catch(()=>{})
    }
    // Write individual file for each filter preset
    const filters=window._hanaLensSettings.customFilters||[]
    let existingFilterFiles=[]
    try{existingFilterFiles=(await invoke('list_filter_files')||[]).map(f=>f.filename)}catch(e){}
    const writtenFilterFiles=new Set()
    for(const flt of filters){
      if(!flt.name)continue
      const slug=_rptSlug(flt.name);if(!slug)continue
      let fn='hana-lens-filter-'+slug+'.json'
      let n=2
      while(writtenFilterFiles.has(fn)){fn='hana-lens-filter-'+slug+n+'.json';n++}
      writtenFilterFiles.add(fn)
      flt._filename=fn
      await invoke('write_filter_file',{filename:fn,content:JSON.stringify({...flt,_filename:undefined},null,2)})
    }
    for(const f of existingFilterFiles){
      if(!writtenFilterFiles.has(f))await invoke('delete_filter_file',{filename:f}).catch(()=>{})
    }
    // Write individual file for each AI prompt
    const aiPrompts=window._hanaLensSettings.aiPrompts||[]
    let existingPromptFiles=[]
    try{existingPromptFiles=(await invoke('list_prompt_files')||[]).map(f=>f.filename)}catch(e){}
    const writtenPromptFiles=new Set()
    for(const pmt of aiPrompts){
      if(!pmt.title)continue
      const slug=_rptSlug(pmt.title);if(!slug)continue
      let fn='hana-lens-prompt-'+slug+'.json'
      let n=2
      while(writtenPromptFiles.has(fn)){fn='hana-lens-prompt-'+slug+n+'.json';n++}
      writtenPromptFiles.add(fn)
      pmt._filename=fn
      await invoke('write_prompt_file',{filename:fn,content:JSON.stringify({...pmt,_filename:undefined},null,2)})
    }
    for(const f of existingPromptFiles){
      if(!writtenPromptFiles.has(f))await invoke('delete_prompt_file',{filename:f}).catch(()=>{})
    }
    await invoke('write_settings',{content:JSON.stringify(window._hanaLensSettings,null,2)})
    if(statusEl){statusEl.textContent='✓ Saved';statusEl.style.color='#107C10';setTimeout(()=>{statusEl.textContent=''},2000)}
    renderNavTree()
  }catch(e){
    if(statusEl){statusEl.textContent='✗ Error: '+e;statusEl.style.color='#C50F1F'}
    console.error('saveSettingsFull failed',e)
  }
}

function showSettingsPanel(activeSection){
  // clean up any active trace ctrl-selection when opening settings
  document.getElementById('trace-file-wrap')?._ctrlSelCleanup?.()
  _simpleSelCleanup?.()
  document.getElementById('empty').style.display='none'
  document.querySelectorAll('.content-panel').forEach(p=>{p.classList.remove('active');p.style.display=''})
  const panel=document.getElementById('panel-settings')
  panel.classList.add('active')
  panel.style.cssText='display:flex;flex-direction:row;overflow:hidden;'

  const s=JSON.parse(JSON.stringify(window._hanaLensSettings||{}))
  const _autoSaveSettings=()=>{}
  if(!activeSection) activeSection=panel.dataset.settingsSection||'color-groups'
  panel.dataset.settingsSection=activeSection
  panel.innerHTML=''

  // ── Left sidebar ──────────────────────────────────────────────────────────
  const sidebar=document.createElement('div')
  sidebar.style.cssText='width:168px;flex-shrink:0;background:#F8F7F6;border-right:1px solid #EDEBE9;padding:12px 0 12px;display:flex;flex-direction:column;'
  const sideTitle=document.createElement('div')
  sideTitle.style.cssText='padding:0 14px 10px;font-size:14px;font-weight:600;color:#323130;'
  sideTitle.textContent='⚙ Settings'
  sidebar.appendChild(sideTitle)

  // ── Right content ─────────────────────────────────────────────────────────
  const content=document.createElement('div')
  content.style.cssText='flex:1;overflow-y:auto;padding:20px 28px 24px;min-width:0;'

  const sectionEls={}
  const navItems=[
    ['color-groups','Nav Color Groups'],
    ['bookmarks','Bookmark Paths'],
    ['filter-presets','Filter Presets'],
    ['filesystem','Filesystem Reference'],
    ['reports','Reports'],
    ['documents','Documents'],
    ['ai-prompts','AI Prompts'],
    ['load-limits','Load Limits'],
  ]
  const showSec=(key)=>{
    activeSection=key
    panel.dataset.settingsSection=key
    Object.entries(sectionEls).forEach(([k,el])=>{ el.style.display=k===key?'':'none' })
    sidebar.querySelectorAll('.sp-nav').forEach(b=>{
      const active=b.dataset.sec===key
      b.style.background=active?'#EFF6FC':''
      b.style.color=active?'#0078D4':'#323130'
      b.style.fontWeight=active?'600':'400'
      b.style.borderLeft=active?'3px solid #0078D4':'3px solid transparent'
    })
  }
  for(const [key,label] of navItems){
    const item=document.createElement('div')
    item.className='sp-nav'
    item.dataset.sec=key
    item.textContent=label
    item.style.cssText='padding:7px 14px 7px 11px;font-size:12px;cursor:pointer;border-left:3px solid transparent;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;'
    item.onclick=()=>showSec(key)
    item.onmouseenter=()=>{ if(activeSection!==key) item.style.background='#EDEBE9' }
    item.onmouseleave=()=>{ if(activeSection!==key) item.style.background='' }
    sidebar.appendChild(item)
  }
  panel.appendChild(sidebar)
  panel.appendChild(content)

  // ── Color Groups ──────────────────────────────────────────────────────────
  const cgSec=document.createElement('div')
  cgSec.innerHTML='<div style="font-size:13px;font-weight:600;color:#323130;margin-bottom:10px;">Nav Color Groups</div>'
  const cgList=document.createElement('div')
  cgList.id='settings-panel-cg-list'
  const rebuildCg=()=>{
    cgList.innerHTML=''
    ;(s.navColorGroups||[]).forEach((g,gi)=>cgList.appendChild(buildGroupRow(gi,g)))
  }
  rebuildCg()
  cgSec.appendChild(cgList)
  const addCgBtn=document.createElement('button')
  addCgBtn.textContent='+ Add Color Group'
  addCgBtn.style.cssText='margin-top:6px;height:28px;padding:0 14px;background:#F3F2F1;border:1px solid #C8C6C4;border-radius:2px;font-size:12px;cursor:pointer;'
  addCgBtn.onclick=()=>{ if(!s.navColorGroups)s.navColorGroups=[]; s.navColorGroups.push({name:'New Group',color:'#EFF6FC',items:[]}); rebuildCg(); _autoSaveSettings() }
  cgSec.appendChild(addCgBtn)
  sectionEls['color-groups']=cgSec
  content.appendChild(cgSec)

  // ── Bookmark Paths ────────────────────────────────────────────────────────
  const bkSec=document.createElement('div')
  bkSec.innerHTML='<div style="font-size:13px;font-weight:600;color:#323130;margin-bottom:10px;">Bookmark Paths</div>'
  const bkList=document.createElement('div')
  bkList.id='settings-panel-bk-list'
  const rebuildBk=()=>{
    bkList.innerHTML=''
    ;(s.bookmarkPaths||[]).forEach((bk,bi)=>{
      const row=document.createElement('div')
      row.style.cssText='display:flex;gap:6px;align-items:center;margin-bottom:6px;'
      const nameIn=document.createElement('input')
      nameIn.type='text';nameIn.value=bk.name||'';nameIn.placeholder='Name (displayed in dropdown)'
      nameIn.style.cssText='width:160px;height:26px;padding:0 6px;border:1px solid #C8C6C4;border-radius:2px;font-size:12px;font-family:inherit;'
      nameIn.oninput=e=>bk.name=e.target.value
      nameIn.onchange=()=>_autoSaveSettings()
      const pathIn=document.createElement('input')
      pathIn.type='text';pathIn.value=bk.path||'';pathIn.placeholder='Full path (C:\\...)'
      pathIn.style.cssText='flex:1;height:26px;padding:0 6px;border:1px solid #C8C6C4;border-radius:2px;font-size:12px;font-family:inherit;'
      pathIn.oninput=e=>bk.path=e.target.value
      pathIn.onchange=()=>_autoSaveSettings()
      const browseBtn=document.createElement('button')
      browseBtn.textContent='📂';browseBtn.title='Browse for folder'
      browseBtn.style.cssText='height:26px;padding:0 7px;background:#F3F2F1;border:1px solid #C8C6C4;border-radius:2px;font-size:13px;cursor:pointer;flex-shrink:0;'
      browseBtn.onclick=async()=>{
        if(!window.__TAURI__?.dialog){browseBtn.style.display='none';return}
        try{
          const result=await window.__TAURI__.dialog.open({directory:true,multiple:false,defaultPath:bk.path||undefined})
          if(!result)return
          const p=typeof result==='string'?result:result[0]
          bk.path=p;pathIn.value=p
          _autoSaveSettings()
        }catch(e){ if(e?.name!=='AbortError') console.warn('browse failed',e) }
      }
      if(!window.__TAURI__?.dialog) browseBtn.style.display='none'
      const delBtn=document.createElement('button')
      delBtn.textContent='✕';delBtn.style.cssText='background:none;border:none;cursor:pointer;font-size:13px;color:#A19F9D;padding:0 4px;'
      delBtn.onclick=()=>{ s.bookmarkPaths.splice(bi,1); rebuildBk(); _autoSaveSettings() }
      row.appendChild(nameIn);row.appendChild(pathIn);row.appendChild(browseBtn);row.appendChild(delBtn)
      bkList.appendChild(row)
    })
  }
  rebuildBk()
  bkSec.appendChild(bkList)
  const addBkBtn=document.createElement('button')
  addBkBtn.textContent='+ Add Bookmark'
  addBkBtn.style.cssText='margin-top:6px;height:28px;padding:0 14px;background:#F3F2F1;border:1px solid #C8C6C4;border-radius:2px;font-size:12px;cursor:pointer;'
  addBkBtn.onclick=()=>{ if(!s.bookmarkPaths)s.bookmarkPaths=[]; s.bookmarkPaths.push({name:'',path:''}); rebuildBk(); _autoSaveSettings() }
  bkSec.appendChild(addBkBtn)
  sectionEls['bookmarks']=bkSec
  content.appendChild(bkSec)

  // ── Filter Presets ────────────────────────────────────────────────────────
  const fpSec=document.createElement('div')
  fpSec.style.cssText='max-width:760px;'
  fpSec.innerHTML='<div style="font-size:13px;font-weight:600;color:#323130;margin-bottom:4px;">Filter Presets</div>'+
    '<div style="font-size:11px;color:#A19F9D;margin-bottom:10px;">Presets for the Trace Explorer filter bar. Each preset appears as a dropdown entry — name is the label, content is loaded into the search field.</div>'
  const fpList=document.createElement('div')
  fpList.id='settings-panel-fp-list'
  const expandedFps=new Set()
  const rebuildFp=()=>{
    fpList.innerHTML=''
    const _fps=s.customFilters||[]
    if(_fps.length===0){
      const ph=document.createElement('div')
      ph.style.cssText='padding:20px 16px;font-size:12px;color:#A19F9D;font-style:italic;text-align:center;'
      ph.textContent='No filter presets configured yet. Use "+ Add Filter" or "+ Import" below.'
      fpList.appendChild(ph)
      return
    }
    _fps.forEach((flt,fi)=>{
      const isExpanded=expandedFps.has(fi)
      const card=document.createElement('div')
      card.style.cssText='border:1px solid #EDEBE9;border-radius:4px;margin-bottom:6px;background:#FAFAF9;overflow:hidden;'
      const header=document.createElement('div')
      header.style.cssText='display:flex;gap:4px;align-items:center;padding:6px 10px;cursor:pointer;user-select:none;background:'+(isExpanded?'#EFF6FC':'#FAFAF9')+';transition:background 0.1s;'
      header.onmouseenter=()=>{ if(!expandedFps.has(fi)) header.style.background='#F3F2F1' }
      header.onmouseleave=()=>{ header.style.background=expandedFps.has(fi)?'#EFF6FC':'#FAFAF9' }
      const toggleBtn=document.createElement('button')
      toggleBtn.textContent=isExpanded?'▼':'▶'
      toggleBtn.style.cssText='background:none;border:none;cursor:pointer;font-size:11px;color:#0078D4;padding:0 2px;width:18px;flex-shrink:0;font-weight:700;'
      toggleBtn.onclick=e=>{ e.stopPropagation();if(expandedFps.has(fi))expandedFps.delete(fi);else expandedFps.add(fi);rebuildFp() }
      const nameLbl=document.createElement('div')
      nameLbl.textContent=flt.name||'(untitled filter)'
      nameLbl.style.cssText='flex:1;font-size:12px;font-weight:600;color:#323130;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;'
      const fpBtnStyle='background:none;border:1px solid #EDEBE9;border-radius:2px;cursor:pointer;font-size:11px;color:#A19F9D;padding:0 6px;height:24px;'
      const fpUpBtn=document.createElement('button');fpUpBtn.textContent='▲';fpUpBtn.style.cssText=fpBtnStyle
      fpUpBtn.title='Move up';fpUpBtn.disabled=fi===0
      fpUpBtn.onclick=e=>{ e.stopPropagation();if(fi>0){const a=s.customFilters;[a[fi-1],a[fi]]=[a[fi],a[fi-1]];rebuildFp()} }
      const fpDnBtn=document.createElement('button');fpDnBtn.textContent='▼';fpDnBtn.style.cssText=fpBtnStyle
      fpDnBtn.title='Move down';fpDnBtn.disabled=fi===_fps.length-1
      fpDnBtn.onclick=e=>{ e.stopPropagation();const a=s.customFilters;if(fi<a.length-1){[a[fi],a[fi+1]]=[a[fi+1],a[fi]];rebuildFp()} }
      const exportFpBtn=document.createElement('button')
      exportFpBtn.textContent='⬇ Export'
      exportFpBtn.title='Download this filter as a JSON file'
      exportFpBtn.style.cssText='background:none;border:1px solid #EDEBE9;border-radius:2px;cursor:pointer;font-size:11px;color:#0078D4;padding:0 8px;height:24px;white-space:nowrap;'
      exportFpBtn.onclick=e=>{
        e.stopPropagation()
        const slug=_rptSlug(flt.name)||'filter'
        const fn='hana-lens-filter-'+slug+'.json'
        const data=JSON.stringify({...flt,_filename:undefined},null,2)
        const a=document.createElement('a')
        a.href='data:application/json;charset=utf-8,'+encodeURIComponent(data)
        a.download=fn;a.click()
      }
      const delFpBtn=document.createElement('button')
      delFpBtn.textContent='🗑 Delete Filter'
      delFpBtn.style.cssText='background:none;border:1px solid #EDEBE9;border-radius:2px;cursor:pointer;font-size:11px;color:#A19F9D;padding:0 8px;height:24px;white-space:nowrap;'
      delFpBtn.onclick=e=>{ e.stopPropagation();s.customFilters.splice(fi,1);rebuildFp() }
      header.appendChild(toggleBtn);header.appendChild(nameLbl);header.appendChild(fpUpBtn);header.appendChild(fpDnBtn);header.appendChild(exportFpBtn);header.appendChild(delFpBtn)
      header.onclick=()=>{ if(expandedFps.has(fi))expandedFps.delete(fi);else expandedFps.add(fi);rebuildFp() }
      card.appendChild(header)
      const body=document.createElement('div')
      body.style.cssText='padding:10px 12px;border-top:1px solid #EDEBE9;'+(isExpanded?'':'display:none;')
      const nameRow=document.createElement('div');nameRow.style.cssText='margin-bottom:8px;'
      const nameLblF=document.createElement('div')
      nameLblF.style.cssText='font-size:11px;font-weight:600;color:#605E5C;margin-bottom:3px;'
      nameLblF.textContent='Filter Name (= dropdown label):'
      const nameIn=document.createElement('input')
      nameIn.type='text';nameIn.value=flt.name||'';nameIn.placeholder='e.g. Replication'
      nameIn.style.cssText='width:100%;box-sizing:border-box;height:26px;padding:0 6px;border:1px solid #C8C6C4;border-radius:2px;font-size:12px;font-family:inherit;font-weight:600;'
      nameIn.oninput=e=>{
        flt.name=e.target.value;nameLbl.textContent=e.target.value||'(untitled filter)'
        const isDup=(s.customFilters||[]).some((f,i)=>i!==fi&&f.name&&f.name.toLowerCase()===e.target.value.trim().toLowerCase())
        nameIn.style.borderColor=isDup?'#C50F1F':'#C8C6C4'
        nameIn.title=isDup?'Duplicate name — each filter must have a unique name':''
      }
      nameRow.appendChild(nameLblF);nameRow.appendChild(nameIn);body.appendChild(nameRow)
      const contentRow=document.createElement('div')
      const contentLbl=document.createElement('div')
      contentLbl.style.cssText='font-size:11px;font-weight:600;color:#605E5C;margin-bottom:4px;'
      contentLbl.textContent='Filter Terms — type and press ; to confirm. Right-click a chip to change its color.'
      const contentChipWrap=document.createElement('div')
      const _ci=_buildChipInput(contentChipWrap,()=>{flt.content=_ci.getValue()})
      contentChipWrap.style.width='100%';contentChipWrap.style.minHeight='40px'
      if(flt.content)_ci.setValue(flt.content)
      contentRow.appendChild(contentLbl);contentRow.appendChild(contentChipWrap);body.appendChild(contentRow)
      card.appendChild(body);fpList.appendChild(card)
    })
  }
  rebuildFp()
  fpSec.appendChild(fpList)
  const _fpBtnRow=document.createElement('div')
  _fpBtnRow.style.cssText='display:flex;gap:6px;margin-top:6px;flex-wrap:wrap;'
  const addFpBtn=document.createElement('button')
  addFpBtn.textContent='+ Add Filter'
  addFpBtn.style.cssText='height:28px;padding:0 14px;background:#F3F2F1;border:1px solid #C8C6C4;border-radius:2px;font-size:12px;cursor:pointer;'
  addFpBtn.onclick=()=>{ if(!s.customFilters)s.customFilters=[]; s.customFilters.push({name:'New Filter',content:''}); expandedFps.add(s.customFilters.length-1); rebuildFp() }
  const importFpBtn=document.createElement('button')
  importFpBtn.textContent='⬆ Import'
  importFpBtn.title='Import a filter from a hana-lens-filter-*.json file'
  importFpBtn.style.cssText='height:28px;padding:0 14px;background:#F3F2F1;border:1px solid #C8C6C4;border-radius:2px;font-size:12px;cursor:pointer;'
  importFpBtn.onclick=()=>{
    const fi2=document.createElement('input')
    fi2.type='file';fi2.accept='.json,application/json'
    fi2.onchange=async()=>{
      const file=fi2.files[0];if(!file)return
      try{
        const txt=await file.text()
        const flt=JSON.parse(txt)
        if(!flt||typeof flt.name!=='string'||!flt.name.trim()) throw new Error('Invalid filter file — missing name')
        const existingNames=(s.customFilters||[]).map(f=>(f.name||'').toLowerCase())
        let name=flt.name.trim()
        let n=2
        while(existingNames.includes(name.toLowerCase())){name=flt.name.trim()+' '+n;n++}
        flt.name=name;delete flt._filename
        if(!s.customFilters)s.customFilters=[]
        s.customFilters.push(flt);expandedFps.add(s.customFilters.length-1);rebuildFp()
      }catch(err){alert('Import failed: '+err.message)}
    }
    fi2.click()
  }
  _fpBtnRow.appendChild(addFpBtn);_fpBtnRow.appendChild(importFpBtn)
  fpSec.appendChild(_fpBtnRow)
  sectionEls['filter-presets']=fpSec
  content.appendChild(fpSec)

  // ── Filesystem Reference ──────────────────────────────────────────────────
  const fsrSec=document.createElement('div')
  fsrSec.innerHTML='<div style="font-size:13px;font-weight:600;color:#323130;margin-bottom:4px;">Filesystem Reference</div>'+
    '<div style="font-size:11px;color:#A19F9D;margin-bottom:8px;">Used for the Permissions comparison column. Paste the content of filesystem_reference.txt here.</div>'
  const fsrArea=document.createElement('textarea')
  fsrArea.value=s.filesystemReference||''
  fsrArea.placeholder='Paste filesystem_reference.txt content here...'
  fsrArea.style.cssText='width:100%;min-height:120px;padding:6px;border:1px solid #C8C6C4;border-radius:2px;font-size:11px;font-family:monospace;resize:vertical;box-sizing:border-box;'
  fsrArea.oninput=e=>{ s.filesystemReference=e.target.value; window.BUNDLED_FS_REFERENCE=e.target.value||'' }
  fsrArea.onchange=()=>_autoSaveSettings()
  fsrSec.appendChild(fsrArea)
  sectionEls['filesystem']=fsrSec
  content.appendChild(fsrSec)

  // ── Reports ───────────────────────────────────────────────────────────────
  const rptSec=document.createElement('div')
  rptSec.style.cssText='max-width:760px;'
  rptSec.innerHTML='<div style="font-size:13px;font-weight:600;color:#323130;margin-bottom:4px;">Reports</div>'+
    '<div style="font-size:11px;color:#A19F9D;margin-bottom:10px;">Predefined reports in the HSI nav. <b>Configuration</b>: comma- or semicolon-separated INI sections. <b>Trace Searches</b>: file pattern with <code style="background:#F3F2F1;padding:0 3px;border-radius:2px;">&lt;host&gt;</code>, <code style="background:#F3F2F1;padding:0 3px;border-radius:2px;">&lt;serviceport&gt;</code>, <code style="background:#F3F2F1;padding:0 3px;border-radius:2px;">&lt;instance&gt;</code> placeholders and <code style="background:#F3F2F1;padding:0 3px;border-radius:2px;">*</code> wildcard (semicolon = OR); searches below with title + search term (semicolon = OR).</div>'
  const rptList2=document.createElement('div')
  rptList2.id='settings-panel-rpt-list'
  const expandedRpts=new Set()
  const rebuildRpt=()=>{
    rptList2.innerHTML=''
    const _rpts=s.reports||[]
    if(_rpts.length===0){
      const ph=document.createElement('div')
      ph.style.cssText='padding:20px 16px;font-size:12px;color:#A19F9D;font-style:italic;text-align:center;'
      ph.textContent='No reports configured yet. Use "+ Add Report" or "+ Import" below.'
      rptList2.appendChild(ph)
      return
    }
    ;(s.reports||[]).forEach((rpt,ri)=>{
      if(!rpt.traceGroups) rpt.traceGroups=[]
      const isExpanded=expandedRpts.has(ri)
      const card=document.createElement('div')
      card.style.cssText='border:1px solid #EDEBE9;border-radius:4px;margin-bottom:6px;background:#FAFAF9;overflow:hidden;'
      const header=document.createElement('div')
      header.style.cssText='display:flex;gap:4px;align-items:center;padding:6px 10px;cursor:pointer;user-select:none;background:'+(isExpanded?'#EFF6FC':'#FAFAF9')+';transition:background 0.1s;'
      header.onmouseenter=()=>{ if(!expandedRpts.has(ri)) header.style.background='#F3F2F1' }
      header.onmouseleave=()=>{ header.style.background=expandedRpts.has(ri)?'#EFF6FC':'#FAFAF9' }
      const toggleBtn=document.createElement('button')
      toggleBtn.textContent=isExpanded?'▼':'▶'
      toggleBtn.style.cssText='background:none;border:none;cursor:pointer;font-size:11px;color:#0078D4;padding:0 2px;width:18px;flex-shrink:0;font-weight:700;'
      toggleBtn.title=isExpanded?'Collapse':'Expand'
      toggleBtn.onclick=e=>{ e.stopPropagation();if(expandedRpts.has(ri))expandedRpts.delete(ri);else expandedRpts.add(ri);rebuildRpt() }
      const titleLbl=document.createElement('div')
      titleLbl.textContent=rpt.title||'(untitled report)'
      titleLbl.style.cssText='flex:1;font-size:12px;font-weight:600;color:#323130;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;'
      const rptBtnStyle='background:none;border:1px solid #EDEBE9;border-radius:2px;cursor:pointer;font-size:11px;color:#A19F9D;padding:0 6px;height:24px;'
      const rptUpBtn=document.createElement('button');rptUpBtn.textContent='▲';rptUpBtn.style.cssText=rptBtnStyle
      rptUpBtn.title='Move up';rptUpBtn.disabled=ri===0
      rptUpBtn.onclick=e=>{ e.stopPropagation();if(ri>0){const a=s.reports;[a[ri-1],a[ri]]=[a[ri],a[ri-1]];rebuildRpt()} }
      const rptDnBtn=document.createElement('button');rptDnBtn.textContent='▼';rptDnBtn.style.cssText=rptBtnStyle
      rptDnBtn.title='Move down';rptDnBtn.disabled=ri===s.reports.length-1
      rptDnBtn.onclick=e=>{ e.stopPropagation();const a=s.reports;if(ri<a.length-1){[a[ri],a[ri+1]]=[a[ri+1],a[ri]];rebuildRpt()} }
      const delRptBtn=document.createElement('button')
      delRptBtn.textContent='🗑 Delete Report';delRptBtn.style.cssText='background:none;border:1px solid #EDEBE9;border-radius:2px;cursor:pointer;font-size:11px;color:#A19F9D;padding:0 8px;height:24px;white-space:nowrap;'
      delRptBtn.onclick=e=>{ e.stopPropagation();s.reports.splice(ri,1);rebuildRpt() }
      const exportRptBtn=document.createElement('button')
      exportRptBtn.textContent='⬇ Export'
      exportRptBtn.title='Download this report as a JSON file'
      exportRptBtn.style.cssText='background:none;border:1px solid #EDEBE9;border-radius:2px;cursor:pointer;font-size:11px;color:#0078D4;padding:0 8px;height:24px;white-space:nowrap;'
      exportRptBtn.onclick=e=>{
        e.stopPropagation()
        const slug=_rptSlug(rpt.title)||'report'
        const fn='hana-lens-report-'+slug+'.json'
        const data=JSON.stringify({...rpt,_filename:undefined},null,2)
        const a=document.createElement('a')
        a.href='data:application/json;charset=utf-8,'+encodeURIComponent(data)
        a.download=fn;a.click()
      }
      const dupRptBtn=document.createElement('button')
      dupRptBtn.textContent='⧉ Duplicate'
      dupRptBtn.title='Create a copy of this report'
      dupRptBtn.style.cssText='background:none;border:1px solid #EDEBE9;border-radius:2px;cursor:pointer;font-size:11px;color:#0078D4;padding:0 8px;height:24px;white-space:nowrap;'
      dupRptBtn.onclick=e=>{
        e.stopPropagation()
        const copy=JSON.parse(JSON.stringify({...rpt,_filename:undefined}))
        const base=(rpt.title||'Report')+' (Copy)'
        const existing=(s.reports||[]).map(r=>r.title||'')
        let newTitle=base
        if(existing.includes(newTitle)){let n=2;while(existing.includes(base+' '+n))n++;newTitle=base+' '+n}
        copy.title=newTitle;copy.id='rpt-'+Date.now();delete copy._filename
        s.reports.splice(ri+1,0,copy)
        expandedRpts.add(ri+1)
        rebuildRpt()
      }
      header.appendChild(toggleBtn);header.appendChild(titleLbl);header.appendChild(rptUpBtn);header.appendChild(rptDnBtn);header.appendChild(exportRptBtn);header.appendChild(dupRptBtn);header.appendChild(delRptBtn)
      header.onclick=()=>{ if(expandedRpts.has(ri))expandedRpts.delete(ri);else expandedRpts.add(ri);rebuildRpt() }
      card.appendChild(header)
      const body=document.createElement('div')
      body.style.cssText='padding:10px 12px;border-top:1px solid #EDEBE9;'+(isExpanded?'':'display:none;')
      const titleRow=document.createElement('div')
      titleRow.style.cssText='margin-bottom:8px;'
      const titleLblF=document.createElement('div')
      titleLblF.style.cssText='font-size:11px;font-weight:600;color:#605E5C;margin-bottom:3px;'
      titleLblF.textContent='Report Title (= menu name):'
      const titleIn=document.createElement('input')
      titleIn.type='text';titleIn.value=rpt.title||'';titleIn.placeholder='e.g. Replication Report'
      titleIn.style.cssText='width:100%;box-sizing:border-box;height:26px;padding:0 6px;border:1px solid #C8C6C4;border-radius:2px;font-size:12px;font-family:inherit;font-weight:600;'
      titleIn.oninput=e=>{
        rpt.title=e.target.value;titleLbl.textContent=e.target.value||'(untitled report)'
        const isDup=(s.reports||[]).some((r,i)=>i!==ri&&r.title&&r.title.toLowerCase()===e.target.value.trim().toLowerCase())
        titleIn.style.borderColor=isDup?'#C50F1F':'#C8C6C4'
        titleIn.title=isDup?'Duplicate title — each report must have a unique name':''
      }
      titleRow.appendChild(titleLblF);titleRow.appendChild(titleIn);body.appendChild(titleRow)
      const cfgRow=document.createElement('div')
      cfgRow.style.cssText='margin-bottom:8px;'
      const cfgLbl=document.createElement('div')
      cfgLbl.style.cssText='font-size:11px;font-weight:600;color:#605E5C;margin-bottom:3px;'
      cfgLbl.textContent='Configuration (INI Sections):'
      const secIn=document.createElement('input')
      secIn.type='text';secIn.value=(rpt.configSections||[]).join(' ; ');secIn.placeholder='e.g. system_replication ; system_replication_communication'
      secIn.style.cssText='width:100%;box-sizing:border-box;height:26px;padding:0 6px;border:1px solid #C8C6C4;border-radius:2px;font-size:12px;font-family:Consolas,monospace;'
      secIn.oninput=e=>{ rpt.configSections=e.target.value.split(/[;,]/).map(x=>x.trim()).filter(Boolean) }
      secIn.onchange=()=>_autoSaveSettings()
      cfgRow.appendChild(cfgLbl);cfgRow.appendChild(secIn);body.appendChild(cfgRow)
      const tgLbl=document.createElement('div')
      tgLbl.style.cssText='font-size:11px;font-weight:600;color:#605E5C;margin-bottom:4px;margin-top:2px;'
      tgLbl.textContent='Trace Searches:'
      body.appendChild(tgLbl)
      const tgCon=document.createElement('div')
      const rebuildTg=()=>{
        tgCon.innerHTML=''
        ;(rpt.traceGroups||[]).forEach((tg,tgi)=>{
          if(!tg.searches) tg.searches=[]
          const tgCard=document.createElement('div')
          tgCard.style.cssText='border:1px solid #EDEBE9;border-radius:3px;padding:7px 9px;margin-bottom:6px;background:#F8F8F7;'
          const fpRow=document.createElement('div')
          fpRow.style.cssText='display:flex;gap:4px;align-items:center;margin-bottom:5px;'
          const fpLbl=document.createElement('span')
          fpLbl.style.cssText='font-size:11px;color:#605E5C;white-space:nowrap;'
          fpLbl.textContent='File:'
          const fpIn=document.createElement('input')
          fpIn.type='text';fpIn.value=tg.filePattern||'';fpIn.placeholder='nameserver_<host>.<serviceport>.* ; indexserver_<host>.<serviceport>.*'
          fpIn.style.cssText='flex:1;height:24px;padding:0 5px;border:1px solid #C8C6C4;border-radius:2px;font-size:11px;font-family:Consolas,monospace;'
          fpIn.oninput=e=>{ tg.filePattern=e.target.value }
          fpIn.onchange=()=>_autoSaveSettings()
          const btnStyle='background:none;border:1px solid #EDEBE9;border-radius:2px;cursor:pointer;font-size:10px;color:#A19F9D;padding:0 4px;height:20px;line-height:1;'
          const tgUpBtn=document.createElement('button');tgUpBtn.textContent='▲';tgUpBtn.style.cssText=btnStyle
          tgUpBtn.title='Move up';tgUpBtn.disabled=tgi===0
          tgUpBtn.onclick=()=>{ if(tgi>0){const a=rpt.traceGroups;[a[tgi-1],a[tgi]]=[a[tgi],a[tgi-1]];rebuildTg();_autoSaveSettings()} }
          const tgDnBtn=document.createElement('button');tgDnBtn.textContent='▼';tgDnBtn.style.cssText=btnStyle
          tgDnBtn.title='Move down';tgDnBtn.disabled=tgi===rpt.traceGroups.length-1
          tgDnBtn.onclick=()=>{ const a=rpt.traceGroups;if(tgi<a.length-1){[a[tgi],a[tgi+1]]=[a[tgi+1],a[tgi]];rebuildTg();_autoSaveSettings()} }
          const delTgBtn=document.createElement('button')
          delTgBtn.textContent='✕';delTgBtn.style.cssText='background:none;border:none;cursor:pointer;font-size:12px;color:#A19F9D;padding:0 4px;'
          delTgBtn.onclick=()=>{ rpt.traceGroups.splice(tgi,1); rebuildTg(); _autoSaveSettings() }
          fpRow.appendChild(fpLbl);fpRow.appendChild(fpIn);fpRow.appendChild(tgUpBtn);fpRow.appendChild(tgDnBtn);fpRow.appendChild(delTgBtn)
          tgCard.appendChild(fpRow)
          const scopeRow=document.createElement('div')
          scopeRow.style.cssText='display:flex;gap:4px;align-items:center;margin-bottom:5px;'
          const scopeLbl=document.createElement('span')
          scopeLbl.style.cssText='font-size:11px;color:#605E5C;white-space:nowrap;'
          scopeLbl.textContent='DB Scope:'
          const scopeSel=document.createElement('select')
          scopeSel.style.cssText='height:24px;padding:0 4px;border:1px solid #C8C6C4;border-radius:2px;font-size:11px;background:#fff;'
          ;[['all','All DBs'],['systemdb','SYSTEMDB only'],['tenant','Tenant only']].forEach(([v,l])=>{
            const o=document.createElement('option');o.value=v;o.textContent=l
            if((tg.dbScope||'all')===v)o.selected=true
            scopeSel.appendChild(o)
          })
          scopeSel.onchange=e=>{ tg.dbScope=e.target.value; _autoSaveSettings() }
          scopeRow.appendChild(scopeLbl);scopeRow.appendChild(scopeSel)
          tgCard.appendChild(scopeRow)
          const exRow=document.createElement('div')
          exRow.style.cssText='display:flex;gap:4px;align-items:center;margin-bottom:5px;'
          const exLbl=document.createElement('span')
          exLbl.style.cssText='font-size:11px;color:#605E5C;white-space:nowrap;'
          exLbl.textContent='Exclude:'
          const exIn=document.createElement('input')
          exIn.type='text';exIn.value=tg.exclude||'';exIn.placeholder='e.g. component_history ; hdbcons ; executed_statements'
          exIn.style.cssText='flex:1;height:24px;padding:0 5px;border:1px solid #C8C6C4;border-radius:2px;font-size:11px;font-family:Consolas,monospace;'
          exIn.oninput=e=>{ tg.exclude=e.target.value }
          exIn.onchange=()=>_autoSaveSettings()
          exRow.appendChild(exLbl);exRow.appendChild(exIn)
          tgCard.appendChild(exRow)
          const srCon=document.createElement('div')
          srCon.style.cssText='padding-left:8px;'
          const rebuildSr=()=>{
            srCon.innerHTML=''
            ;(tg.searches||[]).forEach((sr,sri)=>{
              const srRow=document.createElement('div')
              srRow.style.cssText='display:flex;gap:4px;align-items:center;margin-bottom:3px;'
              const stIn=document.createElement('input')
              stIn.type='text';stIn.value=sr.title||'';stIn.placeholder='Title'
              stIn.style.cssText='width:130px;height:22px;padding:0 4px;border:1px solid #C8C6C4;border-radius:2px;font-size:11px;'
              stIn.oninput=e=>{ sr.title=e.target.value }
              stIn.onchange=()=>_autoSaveSettings()
              const sfIn=document.createElement('input')
              sfIn.type='text';sfIn.value=sr.searchFor||'';sfIn.placeholder='search for...'
              sfIn.style.cssText='flex:1;height:22px;padding:0 4px;border:1px solid #C8C6C4;border-radius:2px;font-size:11px;font-family:Consolas,monospace;'
              sfIn.oninput=e=>{ sr.searchFor=e.target.value }
              sfIn.onchange=()=>_autoSaveSettings()
              const delSrBtn=document.createElement('button')
              delSrBtn.textContent='✕';delSrBtn.style.cssText='background:none;border:none;cursor:pointer;font-size:11px;color:#A19F9D;padding:0 2px;'
              delSrBtn.onclick=()=>{ tg.searches.splice(sri,1); rebuildSr(); _autoSaveSettings() }
              const srBtnStyle='background:none;border:1px solid #EDEBE9;border-radius:2px;cursor:pointer;font-size:9px;color:#A19F9D;padding:0 3px;height:18px;line-height:1;'
              const srUpBtn=document.createElement('button');srUpBtn.textContent='▲';srUpBtn.style.cssText=srBtnStyle
              srUpBtn.title='Move up';srUpBtn.disabled=sri===0
              srUpBtn.onclick=()=>{ if(sri>0){const a=tg.searches;[a[sri-1],a[sri]]=[a[sri],a[sri-1]];rebuildSr();_autoSaveSettings()} }
              const srDnBtn=document.createElement('button');srDnBtn.textContent='▼';srDnBtn.style.cssText=srBtnStyle
              srDnBtn.title='Move down';srDnBtn.disabled=sri===tg.searches.length-1
              srDnBtn.onclick=()=>{ const a=tg.searches;if(sri<a.length-1){[a[sri],a[sri+1]]=[a[sri+1],a[sri]];rebuildSr();_autoSaveSettings()} }
              srRow.appendChild(stIn);srRow.appendChild(sfIn);srRow.appendChild(srUpBtn);srRow.appendChild(srDnBtn);srRow.appendChild(delSrBtn)
              srCon.appendChild(srRow)
            })
            const addSrBtn=document.createElement('button')
            addSrBtn.textContent='+ Search';addSrBtn.style.cssText='height:22px;padding:0 8px;background:#F3F2F1;border:1px solid #C8C6C4;border-radius:2px;font-size:11px;cursor:pointer;margin-top:2px;'
            addSrBtn.onclick=()=>{ if(!tg.searches)tg.searches=[]; tg.searches.push({title:'',searchFor:''}); rebuildSr() }
            srCon.appendChild(addSrBtn)
          }
          rebuildSr();tgCard.appendChild(srCon);tgCon.appendChild(tgCard)
        })
        const addTgBtn=document.createElement('button')
        addTgBtn.textContent='+ Add File Group';addTgBtn.style.cssText='height:24px;padding:0 10px;background:#F3F2F1;border:1px solid #C8C6C4;border-radius:2px;font-size:11px;cursor:pointer;'
        addTgBtn.onclick=()=>{ if(!rpt.traceGroups)rpt.traceGroups=[]; rpt.traceGroups.push({filePattern:'',searches:[]}); rebuildTg() }
        tgCon.appendChild(addTgBtn)
      }
      rebuildTg();body.appendChild(tgCon);card.appendChild(body);rptList2.appendChild(card)
    })
  }
  rebuildRpt()
  rptSec.appendChild(rptList2)
  const _rptBtnRow=document.createElement('div')
  _rptBtnRow.style.cssText='display:flex;gap:6px;margin-top:6px;flex-wrap:wrap;'
  const addRptBtn2=document.createElement('button')
  addRptBtn2.textContent='+ Add Report'
  addRptBtn2.style.cssText='height:28px;padding:0 14px;background:#F3F2F1;border:1px solid #C8C6C4;border-radius:2px;font-size:12px;cursor:pointer;'
  addRptBtn2.onclick=()=>{ if(!s.reports)s.reports=[]; s.reports.push({id:'rpt-'+Date.now(),title:'New Report',configSections:[],traceGroups:[]}); expandedRpts.add(s.reports.length-1); rebuildRpt() }
  const importRptBtn=document.createElement('button')
  importRptBtn.textContent='⬆ Import'
  importRptBtn.title='Import a report from a hana-lens-report-*.json file'
  importRptBtn.style.cssText='height:28px;padding:0 14px;background:#F3F2F1;border:1px solid #C8C6C4;border-radius:2px;font-size:12px;cursor:pointer;'
  importRptBtn.onclick=()=>{
    const fi=document.createElement('input')
    fi.type='file';fi.accept='.json,application/json'
    fi.onchange=async()=>{
      const file=fi.files[0];if(!file)return
      try{
        const txt=await file.text()
        const rpt=JSON.parse(txt)
        if(!rpt||typeof rpt.title!=='string'||!rpt.title.trim()) throw new Error('Invalid report file — missing title')
        const existingTitles=(s.reports||[]).map(r=>(r.title||'').toLowerCase())
        let title=rpt.title.trim()
        let n=2
        while(existingTitles.includes(title.toLowerCase())){title=rpt.title.trim()+' '+n;n++}
        rpt.title=title;rpt.id='rpt-'+Date.now();delete rpt._filename
        if(!s.reports)s.reports=[]
        s.reports.push(rpt);expandedRpts.add(s.reports.length-1);rebuildRpt()
      }catch(err){alert('Import failed: '+err.message)}
    }
    fi.click()
  }
  _rptBtnRow.appendChild(addRptBtn2);_rptBtnRow.appendChild(importRptBtn)
  rptSec.appendChild(_rptBtnRow)
  sectionEls['reports']=rptSec
  content.appendChild(rptSec)

  // ── Documents ─────────────────────────────────────────────────────────────
  const docSec=document.createElement('div')
  if(!s.documents)s.documents=[]
  if(!s.aiPrompts)s.aiPrompts=[]

  // — Documents —
  const dpDocTitle=document.createElement('div')
  dpDocTitle.innerHTML='<div style="font-size:13px;font-weight:600;color:#323130;margin-bottom:4px;">Documents</div>'
  docSec.appendChild(dpDocTitle)
  const dpDocDesc=document.createElement('div')
  dpDocDesc.style.cssText='font-size:11px;color:#605E5C;margin-bottom:12px;line-height:1.5;'
  dpDocDesc.textContent='Links to help pages, SAP Notes, or documentation. Shown in the session nav.'
  docSec.appendChild(dpDocDesc)

  const dpDocList=document.createElement('div')
  dpDocList.style.cssText='display:flex;flex-direction:column;gap:6px;margin-bottom:10px;'
  docSec.appendChild(dpDocList)

  const rebuildDocList=()=>{
    dpDocList.innerHTML=''
    for(let di=0;di<s.documents.length;di++){
      const doc=s.documents[di]
      const row=document.createElement('div')
      row.style.cssText='display:flex;align-items:center;gap:6px;'
      const tInp=document.createElement('input')
      tInp.type='text';tInp.placeholder='Title';tInp.value=doc.title||''
      tInp.style.cssText='flex:1;height:26px;padding:0 6px;border:1px solid #C8C6C4;border-radius:2px;font-size:12px;font-family:inherit;'
      tInp.oninput=e=>s.documents[di].title=e.target.value
      const uInp=document.createElement('input')
      uInp.type='url';uInp.placeholder='https://…';uInp.value=doc.url||''
      uInp.style.cssText='flex:2;height:26px;padding:0 6px;border:1px solid #C8C6C4;border-radius:2px;font-size:12px;font-family:inherit;'
      uInp.oninput=e=>s.documents[di].url=e.target.value
      const openBtn=document.createElement('button')
      openBtn.textContent='🔗 Open'
      openBtn.style.cssText='padding:3px 10px;background:#F3F2F1;border:1px solid #EDEBE9;border-radius:2px;font-size:11px;font-family:inherit;cursor:pointer;white-space:nowrap;'
      openBtn.onclick=()=>{if(doc.url)invoke('open_external_url',{url:doc.url})}
      const delBtn=document.createElement('button')
      delBtn.textContent='🗑'
      delBtn.title='Delete'
      delBtn.style.cssText='padding:3px 8px;background:#F3F2F1;border:1px solid #EDEBE9;border-radius:2px;font-size:11px;font-family:inherit;cursor:pointer;color:#C50F1F;'
      delBtn.onclick=()=>{s.documents.splice(di,1);rebuildDocList()}
      row.appendChild(tInp);row.appendChild(uInp);row.appendChild(openBtn);row.appendChild(delBtn)
      dpDocList.appendChild(row)
    }
  }
  rebuildDocList()

  const dpDocBtnRow=document.createElement('div')
  dpDocBtnRow.style.cssText='display:flex;gap:8px;margin-bottom:22px;'
  const addDocBtn=document.createElement('button')
  addDocBtn.textContent='+ Add Document'
  addDocBtn.style.cssText='padding:5px 14px;background:#F3F2F1;border:1px solid #C8C6C4;border-radius:2px;font-size:12px;font-family:inherit;cursor:pointer;'
  addDocBtn.onclick=()=>{s.documents.push({id:'doc-'+Date.now(),title:'',url:''});rebuildDocList()}
  const importDocBtn=document.createElement('button')
  importDocBtn.textContent='⬆ Import'
  importDocBtn.style.cssText='padding:5px 14px;background:#F3F2F1;border:1px solid #C8C6C4;border-radius:2px;font-size:12px;font-family:inherit;cursor:pointer;'
  importDocBtn.onclick=()=>{
    const fi=document.createElement('input');fi.type='file';fi.accept='.json'
    fi.onchange=async()=>{
      try{
        const txt=await fi.files[0].text()
        const d=JSON.parse(txt)
        if(!d.title)throw new Error('Missing title')
        d.id=d.id||('doc-'+Date.now())
        s.documents.push(d);rebuildDocList()
      }catch(e){alert('Import failed: '+e.message)}
    };fi.click()
  }
  dpDocBtnRow.appendChild(addDocBtn);dpDocBtnRow.appendChild(importDocBtn)
  docSec.appendChild(dpDocBtnRow)

  sectionEls['documents']=docSec
  content.appendChild(docSec)

  // ── AI Prompts ─────────────────────────────────────────────────────────────
  const pmtSec=document.createElement('div')
  const dpPmtTitle=document.createElement('div')
  dpPmtTitle.innerHTML='<div style="font-size:13px;font-weight:600;color:#323130;margin-bottom:4px;">AI Prompts</div>'
  pmtSec.appendChild(dpPmtTitle)
  const dpPmtDesc=document.createElement('div')
  dpPmtDesc.style.cssText='font-size:11px;color:#605E5C;margin-bottom:8px;line-height:1.5;'
  dpPmtDesc.textContent='Prompt templates with placeholders filled from the active session. Shown in the session nav — click to resolve and copy.'
  pmtSec.appendChild(dpPmtDesc)

  const dpPmtHint=document.createElement('div')
  dpPmtHint.style.cssText='margin-bottom:14px;padding:10px 12px;background:#F3F2F1;border:1px solid #EDEBE9;border-radius:3px;font-size:11px;font-family:Consolas,monospace;line-height:1.7;color:#323130;'
  dpPmtHint.innerHTML=[
    '<b>Available placeholders:</b>',
    '<span style="color:#0070C3;">&lt;HANA Database version&gt;</span>  →  HANA build version string',
    '<span style="color:#0070C3;">&lt;OS version&gt;</span>  →  OS name + kernel version',
    '<span style="color:#0070C3;">&lt;HANA Configuration SYSTEMDB&gt;</span>  →  raw SYSTEMDB ini files',
    '<span style="color:#0070C3;">&lt;HANA Configuration DB_xxx&gt;</span>  →  ini files for tenant DB_xxx (e.g. DB_PB4)',
    '<span style="color:#0070C3;">&lt;HANA Configuration TENANTS&gt;</span>  →  all non-SYSTEMDB tenant ini files',
    '<span style="color:#0070C3;">&lt;NETTEST raw data&gt;</span>  →  network test output (use with <span style="color:#0070C3;">NETTEST only</span>)',
  ].join('<br>')
  pmtSec.appendChild(dpPmtHint)

  const dpPmtList=document.createElement('div')
  dpPmtList.style.cssText='display:flex;flex-direction:column;gap:2px;margin-bottom:10px;'
  pmtSec.appendChild(dpPmtList)

  const expandedPmts=new Set()
  const rebuildPmtList=()=>{
    dpPmtList.innerHTML=''
    for(let pi=0;pi<s.aiPrompts.length;pi++){
      const pmt=s.aiPrompts[pi]
      const isExp=expandedPmts.has(pmt.id)
      const card=document.createElement('div')
      card.style.cssText='border:1px solid #EDEBE9;border-radius:3px;background:#fff;margin-bottom:4px;'
      const hdr=document.createElement('div')
      hdr.style.cssText='display:flex;align-items:center;gap:6px;padding:6px 8px;background:#FAFAF9;border-bottom:1px solid '+(isExp?'#EDEBE9':'transparent')+';cursor:pointer;'
      const tog=document.createElement('button')
      tog.textContent=isExp?'▼':'▶'
      tog.style.cssText='background:none;border:none;cursor:pointer;font-size:11px;color:#605E5C;padding:0;width:14px;flex-shrink:0;'
      const titleLbl=document.createElement('span')
      titleLbl.style.cssText='flex:1;font-size:12px;color:#323130;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;'
      titleLbl.innerHTML=escHtml(pmt.title||'(untitled)')+(pmt.nettestOnly?'<span style="font-size:10px;background:#0070C3;color:#fff;padding:1px 5px;border-radius:3px;margin-left:5px;vertical-align:middle;">NETTEST</span>':'')
      const expBtn=document.createElement('button')
      expBtn.textContent='⬇ Export'
      expBtn.style.cssText='padding:2px 8px;background:#F3F2F1;border:1px solid #EDEBE9;border-radius:2px;font-size:11px;font-family:inherit;cursor:pointer;'
      expBtn.onclick=e=>{
        e.stopPropagation()
        const blob=new Blob([JSON.stringify({...pmt,_filename:undefined},null,2)],{type:'application/json'})
        const a=document.createElement('a');a.href=URL.createObjectURL(blob)
        a.download=(pmt._filename||'hana-lens-prompt-'+_rptSlug(pmt.title||'prompt')+'.json');a.click()
      }
      const dupBtn=document.createElement('button')
      dupBtn.textContent='⧉ Duplicate'
      dupBtn.style.cssText='padding:2px 8px;background:#F3F2F1;border:1px solid #EDEBE9;border-radius:2px;font-size:11px;font-family:inherit;cursor:pointer;'
      dupBtn.onclick=e=>{
        e.stopPropagation()
        const copy={...pmt,id:'pmt-'+Date.now(),title:(pmt.title||'Prompt')+' (Copy)',_filename:undefined}
        s.aiPrompts.splice(pi+1,0,copy);rebuildPmtList()
      }
      const delPmtBtn=document.createElement('button')
      delPmtBtn.textContent='🗑 Delete'
      delPmtBtn.style.cssText='padding:2px 8px;background:#F3F2F1;border:1px solid #EDEBE9;border-radius:2px;font-size:11px;font-family:inherit;cursor:pointer;color:#C50F1F;'
      delPmtBtn.onclick=e=>{e.stopPropagation();s.aiPrompts.splice(pi,1);expandedPmts.delete(pmt.id);rebuildPmtList()}
      hdr.appendChild(tog);hdr.appendChild(titleLbl);hdr.appendChild(expBtn);hdr.appendChild(dupBtn);hdr.appendChild(delPmtBtn)
      hdr.onclick=()=>{if(isExp)expandedPmts.delete(pmt.id);else expandedPmts.add(pmt.id);rebuildPmtList()}
      card.appendChild(hdr)
      if(isExp){
        const body=document.createElement('div')
        body.style.cssText='padding:10px;display:flex;flex-direction:column;gap:8px;'
        const tRow=document.createElement('div')
        tRow.style.cssText='display:flex;align-items:center;gap:8px;'
        const tLbl=document.createElement('label')
        tLbl.style.cssText='font-size:12px;color:#605E5C;width:40px;flex-shrink:0;'
        tLbl.textContent='Name'
        const tInp=document.createElement('input')
        tInp.type='text';tInp.value=pmt.title||''
        tInp.style.cssText='flex:1;height:26px;padding:0 6px;border:1px solid #C8C6C4;border-radius:2px;font-size:12px;font-family:inherit;'
        tInp.oninput=e=>{s.aiPrompts[pi].title=e.target.value;titleLbl.textContent=e.target.value||'(untitled)'}
        tRow.appendChild(tLbl);tRow.appendChild(tInp)
        const infoLbl=document.createElement('div')
        infoLbl.style.cssText='font-size:11px;font-weight:600;color:#605E5C;margin-bottom:2px;'
        infoLbl.textContent='Information'
        const infoTxta=document.createElement('textarea')
        infoTxta.value=pmt.information||''
        infoTxta.rows=3
        infoTxta.placeholder='Usage notes, context, instructions for using this prompt…'
        infoTxta.style.cssText='width:100%;box-sizing:border-box;padding:8px;font-family:inherit;font-size:11px;line-height:1.5;border:1px solid #C8C6C4;border-radius:2px;resize:vertical;color:#323130;'
        infoTxta.oninput=e=>s.aiPrompts[pi].information=e.target.value
        const pmtLbl=document.createElement('div')
        pmtLbl.style.cssText='font-size:11px;font-weight:600;color:#605E5C;margin-bottom:2px;'
        pmtLbl.textContent='Prompt'
        const txta=document.createElement('textarea')
        txta.value=pmt.text||''
        txta.rows=8
        txta.style.cssText='width:100%;box-sizing:border-box;padding:8px;font-family:Consolas,monospace;font-size:11px;line-height:1.5;border:1px solid #C8C6C4;border-radius:2px;resize:vertical;'
        txta.oninput=e=>s.aiPrompts[pi].text=e.target.value
        const nettestRow=document.createElement('div')
        nettestRow.style.cssText='display:flex;align-items:center;gap:7px;'
        const nettestChk=document.createElement('input')
        nettestChk.type='checkbox';nettestChk.id='nettest-chk-'+pmt.id;nettestChk.checked=!!pmt.nettestOnly
        nettestChk.style.cssText='cursor:pointer;width:14px;height:14px;'
        nettestChk.onchange=e=>{s.aiPrompts[pi].nettestOnly=e.target.checked;titleLbl.innerHTML=escHtml(s.aiPrompts[pi].title||'(untitled)')+(e.target.checked?'<span style="font-size:10px;background:#0070C3;color:#fff;padding:1px 5px;border-radius:3px;margin-left:5px;vertical-align:middle;">NETTEST</span>':'')}
        const nettestLbl=document.createElement('label')
        nettestLbl.htmlFor='nettest-chk-'+pmt.id
        nettestLbl.style.cssText='font-size:11px;color:#605E5C;cursor:pointer;'
        nettestLbl.textContent='NETTEST only — appears as button in Network Test tab, not in FSID/HSI nav'
        nettestRow.appendChild(nettestChk);nettestRow.appendChild(nettestLbl)
        body.appendChild(tRow);body.appendChild(infoLbl);body.appendChild(infoTxta);body.appendChild(pmtLbl);body.appendChild(txta);body.appendChild(nettestRow)
        card.appendChild(body)
      }
      dpPmtList.appendChild(card)
    }
    if(!s.aiPrompts.length){
      const ph=document.createElement('div')
      ph.style.cssText='font-size:12px;color:#A19F9D;font-style:italic;padding:6px 0;'
      ph.textContent="No prompts yet. Use '+ Add Prompt' or '⬆ Import' below."
      dpPmtList.appendChild(ph)
    }
  }
  rebuildPmtList()

  const dpPmtBtnRow=document.createElement('div')
  dpPmtBtnRow.style.cssText='display:flex;gap:8px;margin-bottom:10px;'
  const addPmtBtn=document.createElement('button')
  addPmtBtn.textContent='+ Add Prompt'
  addPmtBtn.style.cssText='padding:5px 14px;background:#F3F2F1;border:1px solid #C8C6C4;border-radius:2px;font-size:12px;font-family:inherit;cursor:pointer;'
  addPmtBtn.onclick=()=>{
    const np={id:'pmt-'+Date.now(),title:'New Prompt',text:''}
    s.aiPrompts.push(np);expandedPmts.add(np.id);rebuildPmtList()
  }
  const importPmtBtn=document.createElement('button')
  importPmtBtn.textContent='⬆ Import'
  importPmtBtn.style.cssText='padding:5px 14px;background:#F3F2F1;border:1px solid #C8C6C4;border-radius:2px;font-size:12px;font-family:inherit;cursor:pointer;'
  importPmtBtn.onclick=()=>{
    const fi=document.createElement('input');fi.type='file';fi.accept='.json'
    fi.onchange=async()=>{
      try{
        const txt=await fi.files[0].text()
        const p=JSON.parse(txt)
        if(!p.title)throw new Error('Missing title')
        p.id=p.id||('pmt-'+Date.now());p._filename=undefined
        const existing=s.aiPrompts.findIndex(x=>x.title===p.title)
        if(existing>=0){p.title+=' (Import)'}
        s.aiPrompts.push(p);rebuildPmtList()
      }catch(e){alert('Import failed: '+e.message)}
    };fi.click()
  }
  dpPmtBtnRow.appendChild(addPmtBtn);dpPmtBtnRow.appendChild(importPmtBtn)
  pmtSec.appendChild(dpPmtBtnRow)

  // sync changes back to global settings on save
  const _dpOrigSave=saveSettingsFull
  sectionEls['ai-prompts']=pmtSec
  content.appendChild(pmtSec)

  // ── Load Limits ───────────────────────────────────────────────────────────
  const llSec=document.createElement('div')
  llSec.innerHTML='<div style="font-size:13px;font-weight:600;color:#323130;margin-bottom:4px;">Load Limits</div>'
  const llDesc=document.createElement('div')
  llDesc.style.cssText='font-size:11px;color:#605E5C;margin-bottom:14px;line-height:1.5;'
  llDesc.textContent='Controls how much data is loaded at once. Changes take effect on the next file open.'
  llSec.appendChild(llDesc)
  const _llRow=(label,desc,key,min,max,step)=>{
    const row=document.createElement('div')
    row.style.cssText='display:flex;align-items:center;gap:10px;margin-bottom:10px;'
    const lbl=document.createElement('label')
    lbl.style.cssText='font-size:12px;color:#323130;width:240px;flex-shrink:0;'
    lbl.textContent=label
    const inp=document.createElement('input')
    inp.type='number';inp.min=min;inp.max=max;inp.step=step
    inp.value=s[key]??window._hanaLensSettings[key]??100
    inp.style.cssText='width:80px;height:26px;padding:0 6px;border:1px solid #C8C6C4;border-radius:2px;font-size:12px;font-family:inherit;'
    inp.oninput=e=>{const v=parseInt(e.target.value);if(!isNaN(v)&&v>=min&&v<=max)s[key]=v}
    const unit=document.createElement('span')
    unit.style.cssText='font-size:12px;color:#605E5C;'
    unit.textContent='MB'
    const hint=document.createElement('span')
    hint.style.cssText='font-size:11px;color:#A19F9D;'
    hint.textContent=desc
    row.appendChild(lbl);row.appendChild(inp);row.appendChild(unit);row.appendChild(hint)
    return row
  }
  llSec.appendChild(_llRow('Trace file — initial load',
    '(first chunk loaded when opening a trace file)','traceInitLoadMB',10,500,10))
  llSec.appendChild(_llRow('OS Messages file — chunk size',
    '(chunk loaded per step when opening messages / syslog files)','messagesInitLoadMB',1,500,1))
  llSec.appendChild(_llRow('Trace & dump file limit',
    '(report trace files above this are preloaded automatically; runtime dump files above this are skipped in global search)','rteDumpMaxMB',10,500,10))
  sectionEls['load-limits']=llSec
  content.appendChild(llSec)

  // ── Footer: Save · Export · Import ───────────────────────────────────────
  const footer=document.createElement('div')
  footer.style.cssText='display:flex;align-items:center;gap:8px;padding-top:16px;margin-top:20px;border-top:1px solid #EDEBE9;flex-wrap:wrap;'
  const saveBtn=document.createElement('button')
  saveBtn.textContent='💾 Save'
  saveBtn.style.cssText='height:32px;padding:0 16px;background:#107C10;color:#fff;border:none;border-radius:2px;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit;'
  const exportBtn=document.createElement('button')
  exportBtn.textContent='⬆ Export'
  exportBtn.title='Save a copy of settings to any file'
  exportBtn.style.cssText='height:32px;padding:0 14px;background:#fff;color:#323130;border:1px solid #C8C6C4;border-radius:2px;font-size:13px;cursor:pointer;font-family:inherit;'
  const importBtn=document.createElement('button')
  importBtn.textContent='⬇ Import'
  importBtn.title='Load settings from a previously exported file'
  importBtn.style.cssText='height:32px;padding:0 14px;background:#fff;color:#323130;border:1px solid #C8C6C4;border-radius:2px;font-size:13px;cursor:pointer;font-family:inherit;'
  const statusEl=document.createElement('span')
  statusEl.style.cssText='font-size:12px;'
  const pathEl=document.createElement('div')
  pathEl.style.cssText='width:100%;font-size:11px;color:#A19F9D;padding-top:4px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;'
  const pathText=document.createElement('span')
  pathText.textContent='Settings file: …'
  const openFolderBtn=document.createElement('button')
  openFolderBtn.textContent='📂'
  openFolderBtn.title='Open settings folder'
  openFolderBtn.style.cssText='font-size:12px;background:none;border:none;cursor:pointer;padding:0 2px;line-height:1;opacity:0.6;'
  openFolderBtn.onmouseenter=()=>{openFolderBtn.style.opacity='1'}
  openFolderBtn.onmouseleave=()=>{openFolderBtn.style.opacity='0.6'}
  pathEl.appendChild(pathText);pathEl.appendChild(openFolderBtn)
  const _applySettingsPath=p=>{
    if(!p)return
    window._settingsPath=p
    pathText.textContent='Settings file: '+p
    const folder=p.replace(/[/\\][^/\\]+$/,'')
    openFolderBtn.onclick=()=>invoke('open_folder',{path:folder}).catch(()=>{})
  }
  if(window._settingsPath) _applySettingsPath(window._settingsPath)
  invoke('get_settings_path').then(_applySettingsPath).catch(()=>{})
  saveBtn.onclick=()=>{
    const titles=(s.reports||[]).filter(r=>r.title).map(r=>r.title.toLowerCase())
    if(titles.length!==new Set(titles).size){
      statusEl.textContent='✗ Duplicate report titles — each title must be unique';statusEl.style.color='#C50F1F';return
    }
    window._hanaLensSettings=s; saveSettingsFull(statusEl)
  }
  const cancelBtn=document.createElement('button')
  cancelBtn.textContent='✕ Cancel'
  cancelBtn.style.cssText='height:32px;padding:0 14px;background:#fff;color:#323130;border:1px solid #C8C6C4;border-radius:2px;font-size:13px;cursor:pointer;font-family:inherit;'
  cancelBtn.title='Discard changes and close settings'
  cancelBtn.onclick=()=>{ const p=document.getElementById('panel-settings');p.classList.remove('active');p.style.display='';document.getElementById('empty').style.display='' }
  exportBtn.onclick=async()=>{
    try{
      const jsonStr=JSON.stringify(window._hanaLensSettings,null,2)
      if(window.__TAURI__?.dialog){
        const path=await window.__TAURI__.dialog.save({filters:[{name:'JSON Settings',extensions:['json']}],defaultPath:'hana-lens-settings.json'})
        if(!path)return
        await invoke('write_text_file',{path,content:jsonStr})
      }else{
        const a=document.createElement('a')
        a.href='data:application/json;charset=utf-8,'+encodeURIComponent(jsonStr)
        a.download='hana-lens-settings.json'
        a.click()
      }
      statusEl.textContent='✓ Exported';statusEl.style.color='#107C10';setTimeout(()=>{statusEl.textContent=''},3000)
    }catch(e){statusEl.textContent='✗ Export failed: '+e;statusEl.style.color='#C50F1F'}
  }
  importBtn.onclick=async()=>{
    try{
      if(window.__TAURI__?.dialog){
        const result=await window.__TAURI__.dialog.open({filters:[{name:'JSON Settings',extensions:['json']}],multiple:false})
        const filePath=typeof result==='string'?result:(Array.isArray(result)?result[0]:null)
        if(!filePath)return
        const txt=await invoke('read_text_file',{path:filePath})
        const parsed=JSON.parse(txt)
        window._hanaLensSettings=parsed
        await invoke('write_settings',{content:JSON.stringify(parsed,null,2)})
        showSettingsPanel();renderNavTree()
        statusEl.textContent='✓ Imported';statusEl.style.color='#107C10';setTimeout(()=>{statusEl.textContent=''},3000)
      }else{
        const fi=document.createElement('input')
        fi.type='file';fi.accept='.json,application/json'
        fi.onchange=async()=>{
          const file=fi.files[0];if(!file)return
          try{
            const txt=await file.text()
            const parsed=JSON.parse(txt)
            window._hanaLensSettings=parsed
            await invoke('write_settings',{content:JSON.stringify(parsed,null,2)})
            showSettingsPanel();renderNavTree()
            statusEl.textContent='✓ Imported';statusEl.style.color='#107C10';setTimeout(()=>{statusEl.textContent=''},3000)
          }catch(e2){statusEl.textContent='✗ Import failed: '+e2;statusEl.style.color='#C50F1F'}
        }
        fi.click()
      }
    }catch(e){statusEl.textContent='✗ Import failed: '+e;statusEl.style.color='#C50F1F'}
  }
  const backupBtn=document.createElement('button')
  backupBtn.textContent='📦 Backup All'
  backupBtn.title='Copy all settings .json files to a versioned subfolder'
  backupBtn.style.cssText='height:32px;padding:0 14px;background:#fff;color:#323130;border:1px solid #C8C6C4;border-radius:2px;font-size:13px;cursor:pointer;font-family:inherit;'
  backupBtn.onclick=async()=>{
    backupBtn.disabled=true;statusEl.textContent='';statusEl.style.color=''
    try{
      const dest=await invoke('backup_settings',{version:APP_VERSION})
      const folderName=dest.replace(/.*[/\\]/,'')
      statusEl.innerHTML=''
      statusEl.style.color='#107C10'
      const _t=document.createElement('span');_t.textContent='✓ Backup: '
      const _n=document.createElement('span');_n.style.cssText='font-family:monospace;font-size:11px;';_n.textContent=folderName
      const _ob=document.createElement('button');_ob.textContent='📂';_ob.title='Open backup folder'
      _ob.style.cssText='font-size:10px;padding:1px 6px;background:transparent;border:1px solid #C8C6C4;border-radius:2px;cursor:pointer;color:#605E5C;line-height:1.5;margin-left:4px;'
      _ob.onclick=()=>invoke('open_folder',{path:dest}).catch(()=>{})
      statusEl.appendChild(_t);statusEl.appendChild(_n);statusEl.appendChild(_ob)
      setTimeout(()=>{statusEl.innerHTML='';statusEl.style.color=''},8000)
    }catch(e){statusEl.textContent='✗ Backup failed: '+e;statusEl.style.color='#C50F1F'}
    finally{backupBtn.disabled=false}
  }
  footer.appendChild(saveBtn);footer.appendChild(cancelBtn);footer.appendChild(exportBtn);footer.appendChild(importBtn);footer.appendChild(backupBtn);footer.appendChild(statusEl);footer.appendChild(pathEl)
  content.appendChild(footer)

  showSec(activeSection)
}

function showLoadDropdown(evt, mode){
  const dd=document.getElementById('load-dropdown')
  if(!dd) return
  // Toggle: close if already open
  if(dd.style.display==='block'){
    hideLoadDropdown()
    return
  }
  _loadDropdownMode=mode
  dd.innerHTML=''

  const s=window._hanaLensSettings
  const recent=s.recentPaths||[]
  const bookmarks=s.bookmarkPaths||[]
  const isFolderMode=mode==='folder'

  const mkItem=(icon,text,tooltip,onclick)=>{
    const d=document.createElement('div')
    d.className='ctx-item'
    d.style.fontSize='11px'
    d.title=tooltip||''
    d.innerHTML=`<span style="margin-right:4px;">${icon}</span>${escHtml(text)}`
    d.onclick=()=>{ hideLoadDropdown(); onclick() }
    return d
  }

  // Browse action(s)
  if(isFolderMode){
    dd.appendChild(mkItem('📂','Browse for folder…','',()=>loadSmartFolder()))
  }else{
    dd.appendChild(mkItem('📄','Browse for single .trc dump file…','',()=>rteDumpLoadSingle()))
    dd.appendChild(mkItem('📂','Browse for folder with dumps…','Load all runtimedump .trc files from a folder',()=>rteDumpLoadFolder()))
  }

  if(recent.length){
    const sep=document.createElement('div')
    sep.style.cssText='border-top:1px solid #EDEBE9;margin:4px 0;padding:2px 10px;font-size:10px;font-weight:600;color:#A19F9D;text-transform:uppercase;'
    sep.textContent='Recent'
    dd.appendChild(sep)
    for(const p of recent){
      const name=p.replace(/.*[/\\]/,'')
      dd.appendChild(mkItem('📁',name,p,()=>{
        if(isFolderMode){
          // Direct load — no native picker dialog
          const handle=new window.TauriDirHandle(p)
          _lastPickedHandle=handle
          const n=handle.name.toLowerCase()
          if(n.startsWith('hsi_nettest')||n.startsWith('hsi_')) loadHSIFolder(handle)
          else if(n.startsWith('fullsysteminfodump_')) loadFSIDFolder(handle)
          else showLoadTypeDialog(handle)
        } else {
          // rte mode: open file picker starting in this directory
          _lastPickedHandle=new window.TauriDirHandle(p)
          rteDumpLoadSingle()
        }
      }))
    }
  }

  if(bookmarks.length){
    const sep=document.createElement('div')
    sep.style.cssText='border-top:1px solid #EDEBE9;margin:4px 0;padding:2px 10px;font-size:10px;font-weight:600;color:#A19F9D;text-transform:uppercase;'
    sep.textContent='Bookmarks'
    dd.appendChild(sep)
    for(const bk of bookmarks){
      dd.appendChild(mkItem('📌',bk.name||bk.path,bk.path,()=>{
        // Bookmarks open native picker starting at the bookmark path
        _lastPickedHandle=new window.TauriDirHandle(bk.path)
        isFolderMode ? loadSmartFolder() : rteDumpLoadSingle()
      }))
    }
  }

  // Position below the clicked button
  const rect=evt.currentTarget.getBoundingClientRect()
  dd.style.display='block'
  dd.style.top=(rect.bottom+2)+'px'
  dd.style.left=rect.left+'px'
  dd.style.minWidth=Math.max(rect.width,220)+'px'
}

// ── Nav Tree (Multi-FSID accordion) ──────────────────────────────────────
function renderNavTree(){
  const body=document.getElementById('navTreeBody')
  body.innerHTML=''
  if(!fsidSessions.length){
    const ph=document.createElement('div')
    ph.className='nav-item disabled'
    ph.innerHTML='<span class="nav-icon">📂</span>No data loaded'
    body.appendChild(ph)
    if(typeof gsUpdateEnabled==='function') gsUpdateEnabled()
    return
  }
  for(const s of fsidSessions){
    if(s.hsiParentId) continue  // child FSID — rendered inside HSI accordion
    body.appendChild(buildFsidGroup(s))
  }
  if(typeof gsUpdateEnabled==='function') gsUpdateEnabled()
}

function buildFsidGroup(s){
  if(s.type==='hsi') return buildHsiNavGroup(s)
  const hasTopology=s.topoData!=null||'topology.txt' in s.loadedFiles
  const grp=document.createElement('div')
  grp.className='fsid-group open'
  grp.dataset.sid=s.id

  // ── header ──
  const hdr=document.createElement('div')
  hdr.className='fsid-group-header hsi-session-header'
  hdr.innerHTML=`<span class="fsid-group-arrow">▶</span><span class="fsid-group-label" title="${escHtml(s.label)}">${escHtml(s.label)}<span class="fsid-group-subtitle">${escHtml(s.captureInfo)}</span></span>`
  hdr.onclick=()=>{
    grp.classList.toggle('open')
    hdr.classList.toggle('active-group',grp.classList.contains('open'))
  }
  hdr.oncontextmenu=(e)=>{
    e.preventDefault()
    showFsidCtxMenu(s.id,e.clientX,e.clientY)
  }
  grp.appendChild(hdr)

  // ── sub-items ──
  const children=document.createElement('div')
  children.className='fsid-group-children'
  const items=[
    ...(s.type!=='rtedump-single'&&hasTopology?[{icon:'🗺️',label:'Topology',panel:'topology',disabled:false}]:[]),
    ...(s.versionHistoryHandle&&s.type!=='rtedump-single'?[{icon:'📋',label:'Version History',panel:'versionhistory',disabled:false}]:[]),
    ...(s.type!=='rtedump-single'?[{icon:'⚙️',label:'Configuration',panel:'configuration',disabled:false}]:[]),
    ...(s.hostsFileHandle?[{icon:'🌐',label:'HOSTS',panel:'hosts',disabled:false}]:[]),
    ...(s.telemetryHandle?[{icon:'📡',label:'Telemetry Data',panel:'telemetry',disabled:false}]:[]),
    ...(s.nsHistoryHandles?.length?[{icon:'📈',label:'Nameserver History',panel:'nshistory',disabled:false}]:[]),
    ...(s.availabilityHandles?.length?[{icon:'🟢',label:'Availability',panel:'availability',disabled:false}]:[]),
    {icon:'💥',label:`Runtime Dumps (${s.rteDumpHandles?.length||0})`,panel:'rtedumps',disabled:false},
    ...(s.crashDumpHandles?.length?[{icon:'🛑',label:`Crash Dumps (${s.crashDumpHandles.length})`,panel:'crashdumps',disabled:false}]:[]),
    ...(s.type!=='rtedump-single'?[{icon:'📂',label:'Trace Explorer',panel:'traceexplorer',disabled:false}]:[]),
  ]
  for(const it of items){
    const sub=document.createElement('div')
    sub.className='fsid-sub-item'+(it.disabled?' disabled':'')
    sub.dataset.panel=it.panel
    sub.innerHTML=`<span style="font-size:13px;">${it.icon}</span>${it.label}`
    const col=navItemColor(it.label);if(col)sub.style.background=col
    if(!it.disabled) sub.onclick=()=>activateNavItem(s.id,it.panel)
    children.appendChild(sub)
  }
  // ── Reports block ──
  const _isNettest=/nettest/i.test(s.label||'')
  if(!_isNettest && s.type!=='rtedump-single'){
    const _reports=window._hanaLensSettings?.reports||[]
    const rptSep=document.createElement('div')
    rptSep.style.cssText='margin:4px 10px 2px 10px;border-top:1px solid #EDEBE9;font-size:10px;font-weight:600;color:#A19F9D;text-transform:uppercase;letter-spacing:0.5px;padding-top:4px;'
    rptSep.textContent='Reports'
    children.appendChild(rptSep)
    if(_reports.filter(r=>r.title).length===0){
      const ph=document.createElement('div')
      ph.style.cssText='padding:3px 14px;font-size:11px;color:#C8C6C4;font-style:italic;'
      ph.textContent='No reports defined'
      children.appendChild(ph)
    } else {
      for(const rpt of _reports){
        if(!rpt.title) continue
        const rptItem=document.createElement('div')
        rptItem.className='fsid-sub-item'
        rptItem.dataset.rptId=rpt.id
        rptItem.innerHTML=`<span style="font-size:11px;">📊</span>${escHtml(rpt.title)}`
        rptItem.onclick=()=>activateHsiReport(s.id, rpt.id)
        children.appendChild(rptItem)
      }
    }
  }
  // ── Documents section ──────────────────────────────────────────────────────
  if(!_isNettest && s.type!=='rtedump-single'){
    const docsSep=document.createElement('div')
    docsSep.style.cssText='margin:4px 10px 2px 10px;border-top:1px solid #EDEBE9;font-size:10px;font-weight:600;color:#A19F9D;text-transform:uppercase;letter-spacing:0.5px;padding-top:4px;'
    docsSep.textContent='Documents'
    children.appendChild(docsSep)
    const _docsNavEl=document.createElement('div')
    _docsNavEl.className='fsid-sub-item'
    _docsNavEl.dataset.panel='documents'
    _docsNavEl.innerHTML='<span style="font-size:13px;">🔗</span>Documents'
    _docsNavEl.onclick=()=>showDocumentsPanel()
    children.appendChild(_docsNavEl)
  }
  // ── AI Prompts ─────────────────────────────────────────────────────────────
  const _pmts=(window._hanaLensSettings.aiPrompts||[]).filter(p=>p.title&&(_isNettest?p.nettestOnly:!p.nettestOnly))
  if(_pmts.length){
    const pmtSep=document.createElement('div')
    pmtSep.style.cssText='padding:3px 14px 1px;font-size:10px;font-weight:600;color:#A19F9D;letter-spacing:.05em;text-transform:uppercase;border-top:1px solid #EDEBE9;margin-top:4px;'
    pmtSep.textContent='AI Prompts'
    children.appendChild(pmtSep)
    for(const pmt of _pmts){
      const pmtItem=document.createElement('div')
      pmtItem.className='fsid-sub-item'
      pmtItem.innerHTML=`<span style="font-size:11px;">🤖</span>${escHtml(pmt.title)}`
      pmtItem.onclick=()=>runAiPrompt(s.id,pmt.id)
      children.appendChild(pmtItem)
    }
  }
  grp.appendChild(children)
  return grp
}

function activateNavItem(sid,panelKey){
  // clean up any active trace ctrl-selection when navigating away
  document.getElementById('trace-file-wrap')?._ctrlSelCleanup?.()
  _simpleSelCleanup?.()
  // Save trace explorer scroll position — only when trace explorer is the active panel
  if(activePanel==='traceexplorer' && traceExplState && traceExplState.sid===activeFsidId){
    const list=document.querySelector('#panel-traceexplorer .trace-list')
    if(list) traceExplState.scrollTop=list.scrollTop
  }
  // HSI sessions have their own activation flow
  const s=sess(sid)
  if(s&&s.type==='hsi'){
    const tabs=hsiGetTabList(s)
    const lastId=s._hsiLastTabId
    const target=tabs.find(t=>t.id===lastId)||tabs[0]
    if(target) activateHsiTab(sid, target.id, target.id===lastId ? s._hsiLastSubTabId : null)
    return
  }
  // switch active session
  if(activeFsidId!==sid){
    activeFsidId=sid
    if(typeof _gsSetPlaceholder==='function') _gsSetPlaceholder()
    // clear panels that hold session-specific content
    Object.values(_nsChartState).forEach(st=>{if(st?.chart){st.chart.destroy();st.chart=null}})
    document.getElementById('panel-topology').innerHTML=''
    document.getElementById('panel-versionhistory').innerHTML=''
    document.getElementById('panel-configuration').innerHTML=''
    document.getElementById('panel-telemetry').innerHTML=''
    document.getElementById('panel-nshistory').innerHTML=''
    document.getElementById('panel-availability').innerHTML=''
    document.getElementById('panel-rtedumps').innerHTML=''
    document.getElementById('panel-crashdumps').innerHTML=''
    document.getElementById('panel-hosts').innerHTML=''
    document.getElementById('panel-traceexplorer').innerHTML=''
  }
  activePanel=panelKey
  // highlight in nav
  document.getElementById('navTreeBody').querySelectorAll('.fsid-sub-item').forEach(i=>i.classList.remove('active'))
  const grp=document.getElementById('navTreeBody').querySelector(`.fsid-group[data-sid="${sid}"]`)
  if(grp){
    const sub=grp.querySelector(`[data-panel="${panelKey}"]`)
    if(sub){
      sub.classList.add('active')
      sub.style.borderLeftColor=fsidSessions.find(s=>s.id===sid)?.color||'#0078D4'
    }
    // ensure group is open
    if(!grp.classList.contains('open'))grp.classList.add('open')
  }
  // render content
  activateNav(null,panelKey)
}

// ── Context menu ──────────────────────────────────────────────────────────
function showFsidCtxMenu(sid,x,y){
  ctxTargetId=sid
  const m=document.getElementById('fsid-ctx-menu')
  m.style.display='block'
  m.style.left=x+'px'
  m.style.top=y+'px'
  // keep in viewport
  requestAnimationFrame(()=>{
    const r=m.getBoundingClientRect()
    if(r.right>window.innerWidth)m.style.left=(x-r.width)+'px'
    if(r.bottom>window.innerHeight)m.style.top=(y-r.height)+'px'
  })
}
function hideFsidCtxMenu(){
  document.getElementById('fsid-ctx-menu').style.display='none'
  ctxTargetId=null
}
function showRteCtxMenu(idx,x,y){
  _rteCtxIdx=idx
  const m=document.getElementById('rte-ctx-menu')
  m.style.display='block'
  m.style.left=x+'px'
  m.style.top=y+'px'
  requestAnimationFrame(()=>{
    const r=m.getBoundingClientRect()
    if(r.right>window.innerWidth)m.style.left=(x-r.width)+'px'
    if(r.bottom>window.innerHeight)m.style.top=(y-r.height)+'px'
  })
}
function hideRteCtxMenu(){
  const m=document.getElementById('rte-ctx-menu')
  if(m)m.style.display='none'
  _rteCtxIdx=null
}
let _traceLineCtxOrigIdx=null
function showTraceLineCtxMenu(origIdx,x,y){
  _traceLineCtxOrigIdx=origIdx
  const m=document.getElementById('trace-line-ctx-menu')
  if(!m)return
  const sel=window.getSelection()?.toString()?.trim()
  const addItem=document.getElementById('trace-ctx-add-filter')
  if(addItem)addItem.style.display=sel?'':'none'
  m.style.display='block'
  m.style.left=x+'px'
  m.style.top=y+'px'
  requestAnimationFrame(()=>{
    const r=m.getBoundingClientRect()
    if(r.right>window.innerWidth)m.style.left=(x-r.width)+'px'
    if(r.bottom>window.innerHeight)m.style.top=(y-r.height)+'px'
  })
}
function hideTraceLineCtxMenu(){
  const m=document.getElementById('trace-line-ctx-menu')
  if(m)m.style.display='none'
  _traceLineCtxOrigIdx=null
}
function traceJumpToOrigLine(){
  const origIdx=_traceLineCtxOrigIdx
  hideTraceLineCtxMenu()
  if(origIdx==null)return
  const vf=traceExplState?.viewingFile
  if(!vf)return
  // Keep time range + terms; only remove "show only matching lines"
  vf._termFilterOnly=false
  const fh=traceExplState._filterHdr
  if(fh){const st=fh.getState();st.termFilterOnly=false;fh.setState(st);vf._filterFrom=st.filterFrom;vf._filterTo=st.filterTo;vf._searchTerms=st.searchTerms}
  const list=document.getElementById('trace-list')
  if(!list)return
  traceRenderFromLines(list,vf).then?.(()=>{
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      const wrap=document.getElementById('trace-file-wrap')
      if(!wrap)return
      // origIdx is the original line index — find its display position
      const disp=vf._displayOrigIndices
      const pos=disp?disp.indexOf(origIdx):origIdx
      const targetPos=pos>=0?pos:origIdx
      list.scrollTop=wrap.offsetTop+targetPos*_TRACE_LH-list.clientHeight/2+_TRACE_LH/2
      if(vf?._traceForceRender)vf._traceForceRender(targetPos)
    }))
  })
  // Fallback for sync render path (non-Promise)
  requestAnimationFrame(()=>requestAnimationFrame(()=>{
    const wrap=document.getElementById('trace-file-wrap')
    if(!wrap)return
    const disp=vf._displayOrigIndices
    const pos=disp?disp.indexOf(origIdx):origIdx
    const targetPos=pos>=0?pos:origIdx
    list.scrollTop=wrap.offsetTop+targetPos*_TRACE_LH-list.clientHeight/2+_TRACE_LH/2
    if(vf?._traceForceRender)vf._traceForceRender(targetPos)
  }))
}
function traceAddSelToFilter(){
  hideTraceLineCtxMenu()
  const sel=window.getSelection()?.toString()?.trim()
  if(!sel)return
  const fh=traceExplState?._filterHdr
  if(!fh)return
  const st=fh.getState()
  const terms=[...(st.searchTerms||[])]
  if(!terms.some(t=>(typeof t==='string'?t:t.text)===sel))
    terms.push({text:sel,bg:'#808080',fg:null})
  fh.setState({...st,searchTerms:terms})
  traceApplyFilter()
}
function rteDumpOpenInAnalyzer(){
  const idx=_rteCtxIdx
  hideRteCtxMenu()
  const d=rteDumpHandles[idx]
  if(!d){console.error('rteDumpOpenInAnalyzer: no handle for idx',idx);return}
  const path=d.handle?._path
  if(!path){alert('File path not available.');return}
  console.log('Opening in HanaDumpAnalyzer:',path)
  if(window.__TAURI__?.core?.invoke){
    window.__TAURI__.core.invoke('open_in_dump_analyzer',{dumpPath:path})
      .catch(e=>alert('Could not start HanaDumpAnalyzer:\n'+e))
  } else {
    alert('Tauri not available.')
  }
}
function fsidCtxRename(){
  const s=sess(ctxTargetId);if(!s){hideFsidCtxMenu();return}
  const newName=prompt('Rename FSID entry:',s.label)
  if(newName&&newName.trim()){s.label=newName.trim();renderNavTree()}
  hideFsidCtxMenu()
}
function fsidCtxRemove(){
  const s=sess(ctxTargetId);if(!s){hideFsidCtxMenu();return}
  if(!confirm(`Remove "${s.label}" from the list?`)){hideFsidCtxMenu();return}
  // also remove child FSID sessions if this is an HSI session
  const toRemove=new Set([ctxTargetId])
  if(s.type==='hsi') fsidSessions.filter(x=>x.hsiParentId===ctxTargetId).forEach(x=>toRemove.add(x.id))
  fsidSessions=fsidSessions.filter(x=>!toRemove.has(x.id))
  if(toRemove.has(activeFsidId)){
    activeFsidId=fsidSessions.length?fsidSessions[fsidSessions.length-1].id:null
    Object.values(_nsChartState).forEach(st=>{if(st?.chart){st.chart.destroy();st.chart=null}})
    ;['panel-topology','panel-versionhistory','panel-configuration','panel-telemetry','panel-nshistory','panel-availability','panel-rtedumps','panel-crashdumps','panel-hosts','panel-traceexplorer','panel-hsi','panel-settings','panel-documents'].forEach(id=>{const el=document.getElementById(id);if(el){el.innerHTML='';el.style.display='';el.classList.remove('active')}})
    document.getElementById('empty').style.display=fsidSessions.length?'none':'flex'
  }
  hideFsidCtxMenu()
  renderNavTree()
  if(activeFsidId){const _s=sess(activeFsidId);const _defPanel=_s&&(_s.topoData!=null||'topology.txt' in(_s.loadedFiles||{}))?'topology':'configuration';activateNavItem(activeFsidId,_defPanel)}
}

// ── activateNav: renders content for the active session ───────────────────
async function activateNav(clickedItem,panelKey){
  // clean up any active trace ctrl-selection when leaving trace panel
  document.getElementById('trace-file-wrap')?._ctrlSelCleanup?.()
  _simpleSelCleanup?.()
  // hide HSI panel when switching to a regular FSID panel
  const hsiPanel=document.getElementById('panel-hsi')
  if(hsiPanel){hsiPanel.style.display='none';hsiPanel.classList.remove('active')}
  document.getElementById('empty').style.display='none'
  document.querySelectorAll('.content-panel').forEach(p=>{p.classList.remove('active');p.style.display=''})

  if(panelKey==='topology'){
    const panel=document.getElementById('panel-topology')
    panel.classList.add('active')
    const s=activeSess()
    // if we already have parsed topoData for this session, reuse it
    if(s&&s.topoData){renderTopologyApp(s.topoData,panel);return}
    if(!s||!('topology.txt' in s.loadedFiles)){
      panel.innerHTML='<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>No <strong>topology.txt</strong> found in this FSID folder.</span></div>'
      return
    }
    panel.innerHTML='<div style="padding:16px;color:#A19F9D;font-size:12px;">Loading topology.txt…</div>'
    try{
      const file=await s.loadedFiles['topology.txt'].getFile()
      const content=await file.text()
      const data=parseTopology(content)
      s.topoData=data
      renderTopologyApp(data,panel)
    }catch(e){panel.innerHTML=`<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>Error: ${escHtml(String(e))}</span></div>`}
  }

  if(panelKey==='versionhistory'){
    const panel=document.getElementById('panel-versionhistory')
    panel.classList.add('active')
    panel.innerHTML='<div style="padding:16px;"></div>'
    const wrap=panel.firstChild
    const s=activeSess()
    if(!s?.versionHistoryHandle){wrap.innerHTML='<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>No <strong>versionhistory.csv</strong> found at <code>SYS/global/hdb/versionhistory.csv</code>.</span></div>';return}
    try{const file=await s.versionHistoryHandle.getFile();const text=await file.text();wrap.innerHTML=renderVersionHistory(text)}
    catch(e){wrap.innerHTML=`<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>Error: ${escHtml(String(e))}</span></div>`}
  }

  if(panelKey==='configuration'){
    const panel=document.getElementById('panel-configuration')
    panel.classList.add('active')
    panel.innerHTML='<div style="padding:16px;"></div>'
    const wrap=panel.firstChild
    const s=activeSess()
    if(!s?.configDirHandle){
      wrap.innerHTML='<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>No <strong>config</strong> directory found at <code>SYS/global/hdb/custom/config/</code>.</span></div>'
      return
    }
    if(!s.configViewMode) s.configViewMode='pure'
    // If already loaded, render directly
    if(s.configFileHandles.length){
      wrap.innerHTML='<div style="color:#A19F9D;font-size:12px;">Loading…</div>'
      await renderConfigContent(s,wrap)
      return
    }
    // In Tauri, .ini files are accessible directly — scan without picker
    wrap.innerHTML='<div style="color:#A19F9D;font-size:12px;">Loading…</div>'
    await scanConfigDir(s)
    s._configScanned=true
    if(!s.configFileHandles.length){
      wrap.innerHTML='<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>No <strong>.ini files</strong> found in <code>config/</code>.</span></div>'
      return
    }
    await renderConfigContent(s,wrap)
  }

  if(panelKey==='hosts'){
    const panel=document.getElementById('panel-hosts')
    panel.classList.add('active')
    panel.innerHTML='<div style="padding:16px;"></div>'
    const wrap=panel.firstChild
    const s=activeSess()
    if(!s?.hostsFileHandle){
      wrap.innerHTML='<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>No <strong>hosts</strong> file found at <code>etc/hosts</code>.</span></div>'
      return
    }
    try{
      const file=await s.hostsFileHandle.getFile()
      const text=await file.text()
      wrap.innerHTML=`<div class="card"><div class="card-title">🌐 etc/hosts</div><div class="card-body"><pre style="margin:0;padding:0;white-space:pre;font-family:monospace;font-size:0.92em;line-height:1.4;color:#000;overflow-x:auto;">${escHtml(text)}</pre></div></div>`
    }catch(e){
      wrap.innerHTML=`<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>Error: ${escHtml(String(e))}</span></div>`
    }
  }

  if(panelKey==='telemetry'){
    const panel=document.getElementById('panel-telemetry')
    panel.classList.add('active')
    panel.innerHTML='<div style="padding:16px;"></div>'
    const wrap=panel.firstChild
    const s=activeSess()
    if(!s?.telemetryHandle){
      wrap.innerHTML='<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>No <strong>telemetryData.csv</strong> found in this FSID folder.</span></div>'
      return
    }
    try{
      const file=await s.telemetryHandle.getFile()
      const text=await file.text()
      wrap.innerHTML=renderTelemetry(text)
    }catch(e){wrap.innerHTML=`<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>Error: ${escHtml(String(e))}</span></div>`}
  }

  if(panelKey==='nshistory'){
    const panel=document.getElementById('panel-nshistory')
    panel.classList.add('active')
    panel.innerHTML=''
    const s=activeSess()
    nsChartPanel(panel,s)
  }

  if(panelKey==='availability'){
    const panel=document.getElementById('panel-availability')
    panel.classList.add('active')
    panel.innerHTML=''
    const s=activeSess()
    if(!s?.availabilityHandles?.length){
      panel.innerHTML='<div class="not-found-msg" style="margin:16px;"><span class="nf-icon">⚠️</span><span>No <strong>system_availability_*.trc</strong> found at <code>HDB&lt;inst&gt;/&lt;host&gt;/trace/</code>.</span></div>'
      return
    }
    const tabBar=document.createElement('div')
    tabBar.style.cssText='display:flex;border-bottom:1px solid #EDEBE9;background:#F3F2F1;padding:0 12px;overflow-x:auto;white-space:nowrap;position:sticky;top:0;z-index:10;'
    panel.appendChild(tabBar)
    const contentDiv=document.createElement('div')
    contentDiv.style.cssText='padding:16px;'
    panel.appendChild(contentDiv)
    const showHost=async(idx)=>{
      tabBar.querySelectorAll('button').forEach((b,i)=>{b.style.fontWeight=i===idx?'600':'400';b.style.borderBottom=i===idx?'2px solid #0078D4':'2px solid transparent';b.style.color=i===idx?'#0078D4':'#605E5C'})
      contentDiv.innerHTML='<div style="color:#A19F9D;font-size:12px;">Loading…</div>'
      const {hostName,handle}=s.availabilityHandles[idx]
      try{
        const file=await handle.getFile()
        contentDiv.innerHTML=renderAvailability(await file.text(),hostName,file.name)
        const tbody=contentDiv.querySelector('tbody')
        if(tbody){let ri=0;for(const tr of tbody.children){tr._rowIdx=ri;tr._origLine=tr.dataset.origLine||'';ri++};_attachCtrlRowSelect(tbody,el=>el._origLine||'')}
      }catch(e){contentDiv.innerHTML=`<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>Error: ${escHtml(String(e))}</span></div>`}
    }
    s.availabilityHandles.forEach(({hostName},idx)=>{
      const btn=document.createElement('button')
      btn.style.cssText='height:34px;padding:0 14px;border:none;border-bottom:2px solid transparent;background:transparent;font-family:inherit;font-size:12px;color:#605E5C;cursor:pointer;white-space:nowrap;margin-bottom:-1px;'
      btn.textContent=hostName
      btn.onclick=()=>showHost(idx)
      tabBar.appendChild(btn)
    })
    await showHost(0)
  }

  if(panelKey==='rtedumps'){
    const panel=document.getElementById('panel-rtedumps')
    panel.classList.add('active')
    panel.innerHTML=''
    const topRow=document.createElement('div')
    topRow.style.cssText='display:flex;align-items:center;border-bottom:1px solid #EDEBE9;background:#F3F2F1;flex-shrink:0;'
    const tabBar=document.createElement('div')
    tabBar.id='rte-tabbar'
    tabBar.style.cssText='display:flex;flex:1;padding:0 12px;overflow-x:auto;white-space:nowrap;'
    topRow.appendChild(tabBar)
    panel.appendChild(topRow)
    const tabContent=document.createElement('div')
    tabContent.id='rte-tabcontent'
    tabContent.style.cssText='flex:1;overflow-y:auto;'
    panel.appendChild(tabContent)
    const s=activeSess()
    const dumps=s?.rteDumpHandles||[]
    const scanned=s?.rteDumpScannedPaths||[]
    if(dumps.length){
      const overviewBtn=document.createElement('button')
      overviewBtn.dataset.rteid='overview'
      overviewBtn.style.cssText='display:inline-flex;align-items:center;gap:5px;height:36px;padding:0 14px;border:none;border-bottom:2px solid transparent;background:transparent;font-family:inherit;font-size:12px;color:#605E5C;cursor:pointer;white-space:nowrap;'
      overviewBtn.innerHTML='💥 Overview'
      overviewBtn.onclick=()=>rteTabSwitch('overview')
      tabBar.appendChild(overviewBtn)
      const overviewPanel=document.createElement('div')
      overviewPanel.dataset.rtepanel='overview'
      overviewPanel.style.cssText='padding:16px;'
      overviewPanel.innerHTML=renderRteDumps(dumps,scanned)
      tabContent.appendChild(overviewPanel)
      const knowledgeBtn=document.createElement('button')
      knowledgeBtn.dataset.rteid='knowledge'
      knowledgeBtn.style.cssText='display:inline-flex;align-items:center;gap:5px;height:36px;padding:0 14px;border:none;border-bottom:2px solid transparent;background:transparent;font-family:inherit;font-size:12px;color:#605E5C;cursor:pointer;white-space:nowrap;'
      knowledgeBtn.innerHTML='📚 Knowledge'
      knowledgeBtn.onclick=()=>rteTabSwitch('knowledge')
      tabBar.appendChild(knowledgeBtn)
      const knowledgePanel=document.createElement('div')
      knowledgePanel.dataset.rtepanel='knowledge'
      knowledgePanel.style.cssText='display:none;padding:16px;'
      knowledgePanel.innerHTML=renderRteDumpKnowledge()
      tabContent.appendChild(knowledgePanel)
      rteTabSwitch('overview')
    } else {
      const infoPanel=document.createElement('div')
      infoPanel.dataset.rtepanel='overview'
      infoPanel.style.display='block'
      const pathList=scanned.length?scanned.map(p=>`<code>${escHtml(p)}</code>`).join(', '):s?s.rteDumpHdbFound?'<em>no .rtedump files found in this FSID</em>':'<em>no HDB&lt;instance&gt; directory found</em>':'<em>no FSID loaded</em>'
      infoPanel.innerHTML=`<div class="not-found-msg" style="margin:16px;"><span class="nf-icon">⚠️</span><span>No runtime dump files found. Scanned: ${pathList} &nbsp;— use <strong>Load dump file</strong> to open a single file.</span></div>`
      tabContent.appendChild(infoPanel)
      const knowledgeBtn=document.createElement('button')
      knowledgeBtn.dataset.rteid='knowledge'
      knowledgeBtn.style.cssText='display:inline-flex;align-items:center;gap:5px;height:36px;padding:0 14px;border:none;border-bottom:2px solid transparent;background:transparent;font-family:inherit;font-size:12px;color:#605E5C;cursor:pointer;white-space:nowrap;'
      knowledgeBtn.innerHTML='📚 Knowledge'
      knowledgeBtn.onclick=()=>rteTabSwitch('knowledge')
      tabBar.appendChild(knowledgeBtn)
      const knowledgePanel=document.createElement('div')
      knowledgePanel.dataset.rtepanel='knowledge'
      knowledgePanel.style.cssText='display:none;padding:16px;'
      knowledgePanel.innerHTML=renderRteDumpKnowledge()
      tabContent.appendChild(knowledgePanel)
    }
  }

  if(panelKey==='crashdumps'){
    const panel=document.getElementById('panel-crashdumps')
    panel.classList.add('active')
    panel.innerHTML=''
    const topRow=document.createElement('div')
    topRow.style.cssText='display:flex;align-items:center;border-bottom:1px solid #EDEBE9;background:#F3F2F1;flex-shrink:0;'
    const tabBar=document.createElement('div')
    tabBar.id='crash-tabbar'
    tabBar.style.cssText='display:flex;flex:1;padding:0 12px;overflow-x:auto;white-space:nowrap;'
    topRow.appendChild(tabBar);panel.appendChild(topRow)
    const tabContent=document.createElement('div')
    tabContent.id='crash-tabcontent'
    tabContent.style.cssText='flex:1;overflow-y:auto;'
    panel.appendChild(tabContent)
    const s=activeSess()
    const dumps=s?.crashDumpHandles||[]
    const scanned=s?.rteDumpScannedPaths||[]
    const overviewBtn=document.createElement('button')
    overviewBtn.dataset.crashid='overview'
    overviewBtn.style.cssText='display:inline-flex;align-items:center;gap:5px;height:36px;padding:0 14px;border:none;border-bottom:2px solid transparent;background:transparent;font-family:inherit;font-size:12px;color:#605E5C;cursor:pointer;white-space:nowrap;'
    overviewBtn.innerHTML='🛑 Overview'
    overviewBtn.onclick=()=>crashTabSwitch('overview')
    tabBar.appendChild(overviewBtn)
    const overviewPanel=document.createElement('div')
    overviewPanel.dataset.crashpanel='overview'
    overviewPanel.style.cssText='padding:16px;'
    overviewPanel.innerHTML=dumps.length?renderCrashDumps(dumps,scanned):`<div class="not-found-msg" style="margin:16px;"><span class="nf-icon">⚠️</span><span>No crash dump files found.</span></div>`
    tabContent.appendChild(overviewPanel)
    crashTabSwitch('overview')
  }

  if(panelKey==='traceexplorer'){
    const panel=document.getElementById('panel-traceexplorer')
    panel.classList.add('active')
    const s=activeSess()
    if(!s?.traceExplorerData){
      panel.innerHTML='<div class="not-found-msg" style="margin:16px;"><span class="nf-icon">⚠️</span><span>No <strong>HDB&lt;instance&gt;</strong> directory found in this FSID folder.</span></div>'
      return
    }
    if(s.traceExplState){
      // Restore saved state for this session
      traceExplState=s.traceExplState
      traceExplState._pendingScrollRestore=traceExplState.scrollTop||0
      traceRender(panel,s)
    } else {
      traceExplState={sid:s.id,serverIdx:0,stack:[],entries:[],viewingFile:null,sortCol:'name',sortDir:'asc',scrollTop:0,serverStates:{}}
      s.traceExplState=traceExplState
      traceRender(panel,s)
    }
  }
  if(panelKey==='documents'){
    const panel=document.getElementById('panel-documents')
    panel.classList.add('active')
    renderDocumentsPanel(panel)
  }
}

function showDocumentsPanel(){
  const hsiPanel=document.getElementById('panel-hsi')
  if(hsiPanel){hsiPanel.style.display='none';hsiPanel.classList.remove('active')}
  document.getElementById('empty').style.display='none'
  document.querySelectorAll('.content-panel').forEach(p=>{p.classList.remove('active');p.style.display=''})
  const panel=document.getElementById('panel-documents')
  panel.classList.add('active')
  renderDocumentsPanel(panel)
  activePanel='documents'
  document.getElementById('navTreeBody').querySelectorAll('.fsid-sub-item').forEach(i=>i.classList.remove('active'))
  document.getElementById('navTreeBody').querySelectorAll('[data-panel="documents"]').forEach(el=>{
    el.classList.add('active')
    el.style.borderLeftColor='#0078D4'
  })
}

function renderDocumentsPanel(panel){
  const docs=(window._hanaLensSettings.documents||[]).filter(d=>d.title&&d.url)
  if(!docs.length){
    panel.innerHTML='<div class="not-found-msg"><span class="nf-icon">🔗</span><span>No documents configured. Add links in <strong>Settings → Documents</strong>.</span></div>'
    return
  }
  let html='<div style="padding:24px 28px;max-width:760px;">'
  html+='<div style="font-size:17px;font-weight:600;color:#323130;margin-bottom:16px;">Documents</div>'
  html+='<div style="display:flex;flex-direction:column;gap:8px;">'
  for(const doc of docs){
    const urlEnc=escHtml(doc.url)
    const urlJson=JSON.stringify(doc.url)
    html+=`<div style="display:flex;align-items:center;gap:12px;padding:12px 16px;background:#FAFAFA;border:1px solid #EDEBE9;border-radius:4px;">
      <span style="font-size:20px;flex-shrink:0;">🔗</span>
      <div style="flex:1;min-width:0;">
        <div style="font-size:14px;font-weight:600;color:#323130;margin-bottom:2px;">${escHtml(doc.title)}</div>
        <div style="font-size:11px;color:#A19F9D;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${urlEnc}">${urlEnc}</div>
      </div>
      <button onclick="invoke('open_external_url',{url:${urlJson}})" style="flex-shrink:0;padding:5px 14px;background:#0078D4;color:#fff;border:none;border-radius:2px;cursor:pointer;font-size:13px;font-family:inherit;">Open</button>
    </div>`
  }
  html+='</div></div>'
  panel.innerHTML=html
}

// ── Trace Explorer helpers ─────────────────────────────────────────────────
function formatBytes(b){
  if(b==null)return ''
  if(b<1024)return b+' B'
  if(b<1048576)return (b/1024).toFixed(1)+' KB'
  if(b<1073741824)return (b/1048576).toFixed(1)+' MB'
  return (b/1073741824).toFixed(2)+' GB'
}

function traceFileIcon(name){
  const ext=name.split('.').pop().toLowerCase()
  if(['trc','log','txt','out','err'].includes(ext))return '📄'
  if(['gz','zip','tar','bz2'].includes(ext))return '🗜️'
  if(['py','sh','sql','js'].includes(ext))return '📝'
  if(['csv','tsv'].includes(ext))return '📊'
  if(['json','xml','ini','cfg'].includes(ext))return '⚙️'
  return '📄'
}

// Groups split .trc files (e.g. indexserver_host.port.031.trc → group with grey background)
// Excludes .rtedump. files. Returns new entry array with group entries for multi-part files.
function traceGroupCombinedFiles(entries){
  const pattern=/^(.+)\.(\d{3,})\.(trc|csv)$/i
  const groups=new Map()
  const result=[]
  for(const e of entries){
    if(e.isDir){result.push(e);continue}
    const m=e.name.match(pattern)
    if(!m){result.push(e);continue}
    const base=m[1], seq=parseInt(m[2],10), ext=m[3].toLowerCase()
    const key=base+'.'+ext
    if(!groups.has(key))groups.set(key,{base,ext,parts:[]})
    groups.get(key).parts.push({entry:e,seq})
  }
  for(const[,g]of groups){
    const{base,ext,parts}=g
    if(parts.length<2){result.push(parts[0].entry);continue}
    parts.sort((a,b)=>a.seq-b.seq)
    const totalSize=parts.reduce((s,p)=>s+(p.entry.size||0),0)
    const lastMod=Math.max(...parts.map(p=>p.entry.lastModified||0))
    result.push({name:base+'.000.'+ext,isGroup:true,size:totalSize,lastModified:lastMod,
      parts:parts.map(p=>p.entry)})
  }
  return result
}

async function traceRender(panel,s){
  const data=s.traceExplorerData
  if(!data)return
  panel.innerHTML=''

  // ── tab bar ──
  const tabBar=document.createElement('div')
  tabBar.style.cssText='display:flex;border-bottom:1px solid #EDEBE9;background:#F3F2F1;padding:0 12px;overflow-x:auto;white-space:nowrap;flex-shrink:0;'
  panel.appendChild(tabBar)

  data.servers.forEach((srv,idx)=>{
    const btn=document.createElement('button')
    btn.style.cssText='display:inline-flex;align-items:center;gap:5px;height:36px;padding:0 14px;border:none;border-bottom:2px solid transparent;background:transparent;font-family:inherit;font-size:12px;cursor:pointer;white-space:nowrap;'
    btn.textContent=srv.name
    btn.dataset.idx=idx
    if(idx===traceExplState.serverIdx){
      btn.style.color='#0078D4'; btn.style.fontWeight='700'; btn.style.borderBottomColor='#0078D4'
    } else {
      btn.style.color='#605E5C'
    }
    btn.onclick=()=>traceSelectServer(idx)
    tabBar.appendChild(btn)
  })

  // ── breadcrumb ──
  const bc=document.createElement('div')
  bc.id='trace-breadcrumb'
  bc.className='trace-breadcrumb'
  panel.appendChild(bc)

  // ── file list ──
  const list=document.createElement('div')
  list.id='trace-list'
  list.className='trace-list'
  panel.appendChild(list)

  await traceLoadDir()
}

async function traceSelectServer(idx){
  if(!traceExplState)return
  const oldIdx=traceExplState.serverIdx
  if(!traceExplState.serverStates)traceExplState.serverStates={}
  // Save current server state before switching
  traceExplState.serverStates[oldIdx]={
    stack:[...traceExplState.stack],
    viewingFile:traceExplState.viewingFile,
    entries:[...(traceExplState.entries||[])],
    sortCol:traceExplState.sortCol,
    sortDir:traceExplState.sortDir,
    scrollTop:traceExplState.scrollTop
  }
  // Restore saved state for target server (or reset to root)
  const saved=traceExplState.serverStates[idx]
  if(saved){
    traceExplState.stack=saved.stack
    traceExplState.viewingFile=saved.viewingFile
    traceExplState.entries=saved.entries
    traceExplState.sortCol=saved.sortCol
    traceExplState.sortDir=saved.sortDir
    traceExplState.scrollTop=saved.scrollTop
  }else{
    traceExplState.stack=[]
    traceExplState.viewingFile=null
    traceExplState.entries=[]
    traceExplState.sortCol='name'
    traceExplState.sortDir='asc'
    traceExplState.scrollTop=0
  }
  traceExplState.serverIdx=idx
  const panel=document.getElementById('panel-traceexplorer')
  const s=sess(traceExplState.sid)
  if(s) await traceRender(panel,s)
}

async function traceLoadDir(){
  if(!traceExplState)return
  const s=sess(traceExplState.sid)
  if(!s?.traceExplorerData)return
  if(traceExplState.viewingFile){
    const vfName=traceExplState.viewingFile.name.toLowerCase()
    const isTabular=vfName.endsWith('.csv')
    if(isTabular)await traceShowCsvView(s)
    else await traceShowFileView(s)
    return
  }
  const data=s.traceExplorerData
  const srv=data.servers[traceExplState.serverIdx]

  let handle=srv.handle
  for(const frame of traceExplState.stack){handle=frame.handle}

  const dirs=[], files=[]
  try{
    for await(const[name,h]of handle.entries()){
      if(h.kind==='directory')dirs.push({name,handle:h,_path:h._path||'',isDir:true,size:null,lastModified:null})
      else files.push({name,handle:h,_path:h._path||'',isDir:false,size:null,lastModified:null})
    }
  }catch(e){
    document.getElementById('trace-list').innerHTML=`<div style="padding:16px;color:#A19F9D;font-size:12px;">Error: ${escHtml(String(e))}</div>`
    return
  }
  // load file metadata concurrently
  await Promise.all(files.map(async f=>{
    try{const file=await f.handle.getFile();f.size=file.size;f.lastModified=file.lastModified}catch(e){}
  }))
  traceExplState.entries=[...dirs,...files]

  // breadcrumb
  const bc=document.getElementById('trace-breadcrumb')
  if(bc){
    const atRoot=traceExplState.stack.length===0
    if(atRoot){
      let html=`<span class="trace-crumb-root">${escHtml(data.instanceDir)}</span>`
      html+=`<span class="trace-crumb-sep">/</span><span class="trace-crumb-cur">${escHtml(srv.name)}</span>`
      bc.innerHTML=html
    } else {
      let html=`<a class="trace-crumb-link" href="#" onclick="traceNavigateUp(0);return false;">${escHtml(data.instanceDir)}</a>`
      html+=`<span class="trace-crumb-sep">/</span><a class="trace-crumb-link" href="#" onclick="traceNavigateUp(0);return false;">${escHtml(srv.name)}</a>`
      traceExplState.stack.forEach((frame,depth)=>{
        html+=`<span class="trace-crumb-sep">/</span>`
        if(depth<traceExplState.stack.length-1){
          html+=`<a class="trace-crumb-link" href="#" onclick="traceNavigateUp(${depth+1});return false;">${escHtml(frame.name)}</a>`
        } else {
          html+=`<span class="trace-crumb-cur">${escHtml(frame.name)}</span>`
        }
      })
      bc.innerHTML=html
    }
  }
  traceRenderDirList()
}

function traceRenderDirList(){
  const list=document.getElementById('trace-list')
  if(!list)return
  list.innerHTML=''

  if(traceExplState.stack.length>0){
    const up=document.createElement('div')
    up.className='trace-entry'
    up.innerHTML=`<span class="trace-icon">⬆️</span><span class="trace-name">..</span>`
    up.onclick=()=>traceNavigateUp(traceExplState.stack.length-1)
    list.appendChild(up)
  }

  if(traceExplState.entries.length===0){
    list.innerHTML+='<div style="padding:16px;color:#A19F9D;font-size:12px;font-style:italic;">Empty directory</div>'
    return
  }

  // column header
  const sc=traceExplState.sortCol, sd=traceExplState.sortDir, arr=sd==='asc'?' ▲':' ▼'
  const hdr=document.createElement('div')
  hdr.className='trace-header'
  hdr.innerHTML=
    `<span></span>`+
    `<span class="trace-header-cell" onclick="traceSort('name')">Name${sc==='name'?arr:''}</span>`+
    `<span class="trace-header-cell" onclick="traceSort('modified')">Date Modified${sc==='modified'?arr:''}</span>`+
    `<span class="trace-header-cell" style="text-align:right;" onclick="traceSort('size')">Size${sc==='size'?arr:''}</span>`
  list.appendChild(hdr)

  // .rtedump. files → Runtime Dumps panel; .crashdump. → Crash Dumps panel; nameserver_history.trc + system_availability_*.trc → dedicated nav items
  const rawFiles=traceExplState.entries.filter(e=>{
    if(e.isDir)return false
    const n=e.name.toLowerCase()
    if(n.includes('.rtedump.'))return false
    if(n.includes('.crashdump.'))return false
    if(n==='nameserver_history.trc')return false
    if(n.startsWith('system_availability_')&&n.endsWith('.trc'))return false
    return true
  })
  const groupedFiles=traceGroupCombinedFiles(rawFiles)
  const sorted=[
    ...[...traceExplState.entries.filter(e=>e.isDir)].sort((a,b)=>traceSortCmp(a,b,sc,sd)),
    ...[...groupedFiles].sort((a,b)=>traceSortCmp(a,b,sc,sd))
  ]

  sorted.forEach(e=>{
    if(e.isGroup){
      // Grouped part files: render each part individually inside a grey wrapper
      const wrapper=document.createElement('div')
      wrapper.style.cssText='background:#F5F5F5;border:1px solid #EDEBE9;border-radius:3px;margin:1px 0;overflow:hidden;'
      e.parts.forEach(part=>{
        const prow=document.createElement('div')
        prow.className='trace-entry has-cols'
        prow.style.cssText='border-top:none;border-radius:0;'
        const pmod=part.lastModified?new Date(part.lastModified).toLocaleString('de-DE',{year:'2-digit',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):''
        prow.innerHTML=
          `<span class="trace-icon">${traceFileIcon(part.name)}</span>`+
          `<span class="trace-name">${escHtml(part.name)}</span>`+
          `<span class="trace-col-modified">${pmod}</span>`+
          `<span class="trace-col-size">${formatBytes(part.size||0)}</span>`
        prow.onclick=()=>traceOpenFileEntry(part)
        wrapper.appendChild(prow)
      })
      list.appendChild(wrapper)
    } else {
      const row=document.createElement('div')
      row.className='trace-entry has-cols'
      const mod=e.lastModified?new Date(e.lastModified).toLocaleString('de-DE',{year:'2-digit',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):''
      const nameHtml=escHtml(e.name)
      const icon=e.isDir?'📁':traceFileIcon(e.name)
      row.innerHTML=
        `<span class="trace-icon">${icon}</span>`+
        `<span class="trace-name">${nameHtml}</span>`+
        `<span class="trace-col-modified">${mod}</span>`+
        `<span class="trace-col-size">${e.isDir?'':formatBytes(e.size)}</span>`
      if(e.isDir){
        const origIdx=traceExplState.entries.indexOf(e)
        row.onclick=()=>traceNavigateInto(origIdx)
      } else {
        row.onclick=()=>traceOpenFileEntry(e)
      }
      list.appendChild(row)
    }
  })
  if(traceExplState._pendingScrollRestore!=null){
    const sv=traceExplState._pendingScrollRestore
    traceExplState._pendingScrollRestore=null
    requestAnimationFrame(()=>{list.scrollTop=sv})
  }
}

function traceSortCmp(a,b,col,dir){
  const d=dir==='asc'?1:-1
  if(col==='name') return d*a.name.localeCompare(b.name)
  if(col==='modified') return d*((a.lastModified||0)-(b.lastModified||0))
  if(col==='size') return d*((a.size||0)-(b.size||0))
  return 0
}

function traceSort(col){
  if(!traceExplState)return
  traceExplState.sortDir=traceExplState.sortCol===col&&traceExplState.sortDir==='asc'?'desc':'asc'
  traceExplState.sortCol=col
  traceRenderDirList()
}

async function traceNavigateInto(idx){
  if(!traceExplState)return
  const e=traceExplState.entries[idx]
  if(!e||!e.isDir)return
  traceExplState.stack.push({name:e.name,handle:e.handle})
  await traceLoadDir()
}

async function traceNavigateUp(depth){
  if(!traceExplState)return
  traceExplState.viewingFile=null
  traceExplState.stack=traceExplState.stack.slice(0,depth)
  await traceLoadDir()
}

async function traceOpenFile(idx){
  if(!traceExplState)return
  const e=traceExplState.entries[idx]
  if(!e||e.isDir)return
  await traceOpenFileEntry(e)
}

async function traceOpenFileEntry(e){
  if(!traceExplState||!e||e.isDir)return
  traceExplState.viewingFile={name:e.name,handle:e.handle,_path:e._path||e.handle?._path||'',offset:0,fileSize:0}
  await traceLoadDir()
}

async function traceCloseFile(){
  if(!traceExplState)return
  const vf=traceExplState.viewingFile
  if(vf?._rustBacked&&vf._path){
    invoke('trace_close',{path:vf._path}).catch(()=>{})
  }
  traceExplState.viewingFile=null
  await traceLoadDir()
}

function renderCsvTable(text,name){
  const allLines=text.split('\n').map(l=>l.replace(/\r$/,'')).filter(l=>l.trim())
  if(!allLines.length)return '<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>CSV is empty or has no data rows.</span></div>'
  // Separate leading #-comment / metadata lines (e.g. "#1;2024-08-18 19:18:02.384000")
  let li=0
  const metaLines=[]
  while(li<allLines.length&&allLines[li].startsWith('#'))metaLines.push(allLines[li++])
  const dataLines=allLines.slice(li)
  if(!dataLines.length)return '<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>CSV is empty or has no data rows.</span></div>'
  const sep=dataLines[0].includes(';')?';':','
  let headers,rows
  if(metaLines.length){
    // No header row — determine column count from first 10 data rows (ignore trailing empty cells)
    const maxCols=Math.max(...dataLines.slice(0,10).map(l=>{
      const p=l.split(sep);let n=p.length;while(n>0&&p[n-1]==='')n--;return n
    }))
    headers=Array.from({length:maxCols},(_,i)=>`Col ${i+1}`)
    rows=dataLines
  }else{
    headers=dataLines[0].split(sep)
    rows=dataLines.slice(1).filter(l=>l!==dataLines[0])
  }
  const metaNote=metaLines.length?`<span style="font-size:10px;color:#A19F9D;margin-left:8px;">${escHtml(metaLines.join(' | '))}</span>`:''
  let html=`<div class="card"><div class="card-title">📊 ${escHtml(name)} <span style="font-weight:400;font-size:11px;color:#605E5C;">${rows.length.toLocaleString()} rows</span>${metaNote}</div>`+
    `<div style="overflow-x:auto;max-height:calc(100vh - 160px);overflow-y:auto;">`+
    `<table class="data-table" style="white-space:nowrap;width:auto;min-width:100%;">`+
    `<thead style="position:sticky;top:0;z-index:5;"><tr>`
  for(const h of headers)html+=`<th>${escHtml(h)}</th>`
  html+=`</tr></thead><tbody>`
  for(const row of rows){
    const cells=row.split(sep)
    html+='<tr>'
    for(let i=0;i<headers.length;i++)html+=`<td><span class="mono">${escHtml(cells[i]??'')}</span></td>`
    html+='</tr>'
  }
  html+=`</tbody></table></div></div>`
  return html
}

async function traceShowCsvView(s){
  const data=s.traceExplorerData
  const srv=data.servers[traceExplState.serverIdx]
  const vf=traceExplState.viewingFile
  const bc=document.getElementById('trace-breadcrumb')
  if(bc){
    let html=`<a class="trace-crumb-link" href="#" onclick="traceNavigateUp(0);return false;">${escHtml(data.instanceDir)}</a>`
    html+=`<span class="trace-crumb-sep">/</span><a class="trace-crumb-link" href="#" onclick="traceNavigateUp(0);return false;">${escHtml(srv.name)}</a>`
    traceExplState.stack.forEach((frame,depth)=>{
      html+=`<span class="trace-crumb-sep">/</span>`
      html+=`<a class="trace-crumb-link" href="#" onclick="traceNavigateUp(${depth+1});return false;">${escHtml(frame.name)}</a>`
    })
    html+=`<span class="trace-crumb-sep">/</span>`
    html+=`<span class="trace-crumb-cur" style="user-select:text;cursor:text;">${escHtml(vf.name)}</span>`
    _traceCopyPath=vf._path||vf.handle?._path||vf.name
    html+=`<button onclick="traceCopyBreadcrumbPath(this)" title="Copy full path to clipboard" style="margin-left:6px;background:none;border:none;cursor:pointer;font-size:12px;padding:1px 4px;color:#A19F9D;border-radius:2px;line-height:1;" onmouseenter="this.style.color='#323130'" onmouseleave="this.style.color='#A19F9D'">📋</button>`
    bc.innerHTML=html
  }
  const list=document.getElementById('trace-list')
  if(!list)return
  list.innerHTML=''
  const up=document.createElement('div')
  up.className='trace-entry'
  up.innerHTML=`<span class="trace-icon">⬆️</span><span class="trace-name">..</span>`
  up.onclick=()=>traceCloseFile()
  list.appendChild(up)
  const loading=document.createElement('div')
  loading.style.cssText='padding:16px;color:#605E5C;font-size:12px;'
  loading.textContent='Loading…'
  list.appendChild(loading)
  try{
    const file=await vf.handle.getFile()
    const text=await file.text()
    loading.remove()
    const wrap=document.createElement('div')
    wrap.style.cssText='padding:8px 14px;overflow:auto;flex:1;'
    wrap.innerHTML=renderCsvTable(text,vf.name)
    list.appendChild(wrap)
  }catch(e){loading.textContent='Error: '+String(e)}
}

async function traceShowFileView(s){
  const data=s.traceExplorerData
  const srv=data.servers[traceExplState.serverIdx]
  const vf=traceExplState.viewingFile
  vf._lines=[]
  vf._bookmarks=vf._bookmarks||new Set()
  vf._bookmarkCursor=null
  vf._termMatchLines=[]
  vf._termMatchCursor=null
  const bc=document.getElementById('trace-breadcrumb')
  if(bc){
    let html=`<a class="trace-crumb-link" href="#" onclick="traceNavigateUp(0);return false;">${escHtml(data.instanceDir)}</a>`
    html+=`<span class="trace-crumb-sep">/</span><a class="trace-crumb-link" href="#" onclick="traceNavigateUp(0);return false;">${escHtml(srv.name)}</a>`
    traceExplState.stack.forEach((frame,depth)=>{
      html+=`<span class="trace-crumb-sep">/</span>`
      html+=`<a class="trace-crumb-link" href="#" onclick="traceNavigateUp(${depth+1});return false;">${escHtml(frame.name)}</a>`
    })
    html+=`<span class="trace-crumb-sep">/</span>`
    html+=`<span class="trace-crumb-cur" style="user-select:text;cursor:text;" title="Click to select">${escHtml(vf.name)}</span>`
    _traceCopyPath=vf._path||vf.handle?._path||vf.name
    html+=`<button onclick="traceCopyBreadcrumbPath(this)" title="Copy full path to clipboard" style="margin-left:6px;background:none;border:none;cursor:pointer;font-size:12px;padding:1px 4px;color:#A19F9D;border-radius:2px;line-height:1;" onmouseenter="this.style.color='#323130'" onmouseleave="this.style.color='#A19F9D'">📋</button>`
    bc.innerHTML=html
  }
  const list=document.getElementById('trace-list')
  if(!list)return
  list.innerHTML=''
  // Sticky file-header: back button + filter toolbar stay visible while scrolling
  const stickyHdr=document.createElement('div')
  stickyHdr.id='trace-sticky-hdr'
  stickyHdr.style.cssText='position:sticky;top:0;z-index:6;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,0.1);'
  const up=document.createElement('div')
  up.className='trace-entry'
  up.innerHTML=`<span class="trace-icon">⬆️</span><span class="trace-name">..</span>`
  up.onclick=()=>traceCloseFile()
  stickyHdr.appendChild(up)
  list.appendChild(stickyHdr)
  // Toolbar + filter panel — built by shared module
  const btnStyle='padding:2px 10px;font-size:11px;font-family:inherit;border-radius:2px;cursor:pointer;'
  const fh=_buildFileFilterHeader(stickyHdr,{
    initialState:vf._filterFrom||vf._filterTo||vf._searchTerms?.length||vf._termFilterOnly?{
      filterFrom:vf._filterFrom,filterTo:vf._filterTo,
      searchTerms:vf._searchTerms,termFilterOnly:vf._termFilterOnly}:null,
    onApply:(st)=>{
      const timeChanged=st.filterFrom!==vf._filterFrom||st.filterTo!==vf._filterTo
      vf._filterFrom=st.filterFrom;vf._filterTo=st.filterTo
      vf._searchTerms=st.searchTerms;vf._termFilterOnly=st.termFilterOnly
      fh.setFilterBtnActive(!!(vf._filterFrom||vf._filterTo||vf._searchTerms.length||vf._termFilterOnly))
      if(timeChanged){if(vf._bookmarks)vf._bookmarks.clear();vf._bookmarkCursor=null}
      traceRenderFromLines(list,vf)
    },
    onClear:()=>{
      vf._filterFrom=null;vf._filterTo=null;vf._searchTerms=[];vf._termFilterOnly=false
      vf._termMatchLines=[];vf._termMatchCursor=null
      if(vf._bookmarks)vf._bookmarks.clear();vf._bookmarkCursor=null
      fh.setState({filterFrom:null,filterTo:null,searchTerms:[],termFilterOnly:false})
      fh.setInfo('');fh.setFilterBtnActive(false)
      traceRenderFromLines(list,vf)
    },
    onNavUp:()=>traceBookmarkNav(-1),
    onNavDown:()=>traceBookmarkNav(1),
  })
  traceExplState._filterHdr=fh
  // expose nav button IDs for existing bookmark nav code
  fh.navUp.id='trace-nav-up';fh.navDown.id='trace-nav-down'
  fh.infoSpan.id='trace-filter-info'
  fh.loadMoreBtn.id='trace-load-more-btn'
  // copy bookmarks button (inserted after navDown in toolbar)
  const _bmCopyBtn=document.createElement('button')
  _bmCopyBtn.id='_trace-bm-copy-btn'
  _bmCopyBtn.title='Copy all bookmarked lines to clipboard'
  _bmCopyBtn.style.cssText='padding:2px 10px;font-size:11px;font-family:inherit;border-radius:2px;cursor:pointer;background:#fff;color:#323130;border:1px solid #C8C6C4;display:none;'
  _bmCopyBtn.textContent='📋 Bookmarks'
  _bmCopyBtn.onclick=traceCopyBookmarks
  fh.navDown.after(_bmCopyBtn)
  // ⓘ Selection-help tooltip (singleton, reused across re-renders)
  let _infoTip=document.getElementById('_trace-info-tip')
  if(!_infoTip){_infoTip=document.createElement('div');_infoTip.id='_trace-info-tip';_infoTip.style.cssText='display:none;position:fixed;z-index:9999;background:#323130;color:#fff;border-radius:4px;padding:8px 12px;font-size:11px;line-height:1.5;max-width:320px;box-shadow:0 2px 8px rgba(0,0,0,0.3);pointer-events:none;';document.body.appendChild(_infoTip)}
  _infoTip.textContent='To select lines or ranges, hold the Ctrl (or ⌘ Command on Mac) key and click lines with the mouse. To select a range, hold the mouse button and drag over the area you want to select.'
  const _infoBtn=document.createElement('span')
  _infoBtn.textContent='ⓘ'
  _infoBtn.style.cssText='cursor:default;font-size:14px;color:#605E5C;padding:2px 5px;user-select:none;'
  _infoBtn.onmouseenter=()=>{const r=_infoBtn.getBoundingClientRect();_infoTip.style.left=Math.min(r.left,window.innerWidth-330)+'px';_infoTip.style.top=(r.bottom+4)+'px';_infoTip.style.display='block'}
  _infoBtn.onmouseleave=()=>{_infoTip.style.display='none'}
  _bmCopyBtn.after(_infoBtn)
  try{
    const filePath=vf.handle?._path
    if(filePath&&window.__TAURI__?.core?.invoke){
      // ── Rust-backed path: fast native indexing ──────────────────────────────
      const loading=document.createElement('div')
      loading.style.cssText='padding:12px 16px;font-size:11px;color:#605E5C;'
      loading.textContent='Indexing file…'
      list.appendChild(loading)
      let info
      try{
        info=await invoke('trace_open',{path:filePath})
      }finally{
        loading.remove()
      }
      vf._rustBacked=true
      vf._path=filePath
      vf._lineCount=info.lineCount
      vf.fileSize=info.fileSize
      vf.offset=info.fileSize  // fully indexed — hide "load more" button
      if(!vf._filterFrom&&!vf._filterTo&&info.firstTs){
        const hint=info.lastTs?'start · end of trace · both editable':'start of trace · To = From + 30 min · both editable'
        traceExplState._filterHdr?.setFirstLastTs(info.firstTs,info.lastTs||null,hint)
      }
      await traceRenderFromLines(list,vf)
    }else{
      // ── JS fallback path (no Tauri path available) ──────────────────────────
      const file=await vf.handle.getFile()
      vf.fileSize=file.size
      const MAX=(window._hanaLensSettings?.traceInitLoadMB||100)*1024*1024
      const end=Math.min(MAX,file.size)
      const text=await file.slice(0,end).text()
      vf.offset=end
      const MAX_LINE=5000
      let rawLines=text.split('\n')
      traceExplState._partialLine=end<file.size?(rawLines.pop()||''):''
      const safeLines=rawLines.map(l=>l.length>MAX_LINE?l.slice(0,MAX_LINE)+' … [line truncated]':l)
      let truncatedCount=rawLines.filter((l,i)=>safeLines[i]!==l).length
      vf._lines=safeLines
      if(!vf._filterFrom&&!vf._filterTo){
        let firstTs=null
        for(const line of vf._lines){const ts=traceExtractTimestamp(line);if(ts){firstTs=ts;break}}
        if(firstTs){
          let lastTs=null
          if(end>=file.size){
            for(let i=vf._lines.length-1;i>=0;i--){const ts=traceExtractTimestamp(vf._lines[i]);if(ts){lastTs=ts;break}}
          }else{
            try{
              const tailText=await file.slice(Math.max(0,file.size-2048),file.size).text()
              const tailLines=tailText.split('\n')
              for(let i=tailLines.length-1;i>=0;i--){const ts=traceExtractTimestamp(tailLines[i]);if(ts){lastTs=ts;break}}
            }catch(e){}
          }
          const hint=lastTs?'start · end of trace · both editable':'start of trace · To = From + 30 min · both editable'
          traceExplState._filterHdr?.setFirstLastTs(firstTs,lastTs||null,hint)
        }
      }
      traceRenderFromLines(list,vf)
      if(truncatedCount){
        const warn=document.createElement('div')
        warn.style.cssText='margin:4px 14px;padding:4px 10px;background:#FFFBE6;border:1px solid #FFE58F;border-radius:2px;font-size:11px;color:#AD6800;'
        warn.textContent=`⚠ ${truncatedCount} line(s) truncated to ${MAX_LINE} characters`
        list.insertBefore(warn,document.getElementById('trace-file-wrap'))
      }
    }
    if(traceExplState._pendingScrollRestore!=null){
      const sv=traceExplState._pendingScrollRestore
      traceExplState._pendingScrollRestore=null
      requestAnimationFrame(()=>{list.scrollTop=sv})
    }
  }catch(e){
    list.innerHTML+=`<div style="padding:16px;color:#A19F9D;font-size:12px;">Cannot read file: ${escHtml(String(e))}</div>`
  }
}

async function traceLoadAllRemaining(){
  const vf=traceExplState?.viewingFile;if(!vf)return
  if(vf._rustBacked)return  // rust-backed: all lines already indexed
  const btn=document.getElementById('trace-load-more-btn')
  const oldLineCount=vf._lines.length
  const MAX_LINE=5000
  try{
    const file=await vf.handle.getFile()
    const MAX=(window._hanaLensSettings?.traceInitLoadMB||100)*1024*1024
    while(vf.offset<file.size){
      const end=Math.min(vf.offset+MAX,file.size)
      if(btn)btn.textContent=`Loading… ${formatBytes(end)} / ${formatBytes(file.size)}`
      const text=await file.slice(vf.offset,end).text()
      vf.offset=end
      const combined=(traceExplState._partialLine||'')+text
      traceExplState._partialLine=''
      let rawLines=combined.split('\n')
      if(end<file.size){traceExplState._partialLine=rawLines.pop()||''}
      const safeLines=rawLines.map(l=>l.length>MAX_LINE?l.slice(0,MAX_LINE)+' … [line truncated]':l)
      vf._lines=vf._lines.concat(safeLines)
    }
    const list=document.getElementById('trace-list')
    if(list) _traceAppendRemainingChunks(list,vf,oldLineCount)
  }catch(e){
    if(btn){btn.disabled=false;btn.textContent='⚠️ Load failed — click to retry';btn.style.color='#CF1322';btn.style.borderColor='#CF1322';btn.onclick=async()=>{btn.disabled=true;await traceLoadAllRemaining()}}
    const info=document.getElementById('trace-filter-info')
    if(info)info.textContent='Load error: '+String(e?.message||e)
  }
}

function _traceAppendRemainingChunks(list,vf,fromLine){
  const wrap=document.getElementById('trace-file-wrap')
  const observer=vf._traceObserver
  // Fall back to full re-render if: no existing wrapper/observer, or filter is active
  if(!wrap||!observer||vf._displayOrigIndices){traceRenderFromLines(list,vf);return}
  const lmb=document.getElementById('trace-load-more-btn');if(lmb)lmb.style.display='none'
  const info=document.getElementById('trace-filter-info')
  if(info)info.textContent=`${vf._lines.length.toLocaleString()} lines`
  const showNums=true
  const opts={searchTerms:vf._searchTerms||[],bookmarks:vf._bookmarks||null,onBookmarkToggle:traceToggleBookmark}
  // The existing observer closure already reads from vf._lines (captured by ref), so new
  // placeholder chunks registered with it will get the correct lines when triggered.
  for(let i=fromLine;i<vf._lines.length;i+=_TRACE_CHUNK){
    const count=Math.min(_TRACE_CHUNK,vf._lines.length-i)
    const ph=document.createElement('div');ph.dataset.start=i;ph.dataset.count=count
    ph.style.cssText=`height:${count*_TRACE_LH}px;display:flex;min-width:100%;user-select:none;-webkit-user-select:none;position:relative;`;ph._rendered=false
    observer.observe(ph);wrap.appendChild(ph)
  }
  // Update _traceForceRender to cover the full (extended) chunk list
  const getLines=()=>vf._lines
  vf._traceForceRender=(lineIdx)=>{
    const ci=Math.floor(lineIdx/_TRACE_CHUNK)
    const ph=wrap.children[ci]
    if(ph&&!ph._rendered){
      ph._rendered=true;observer.unobserve(ph)
      const start=parseInt(ph.dataset.start),count=parseInt(ph.dataset.count)
      ph.replaceWith(traceCreateChunk(getLines().slice(start,start+count),start,showNums,opts))
    }
  }
}

const _TRACE_CHUNK=500
const _TRACE_LH=15
const _TRACE_MAX_LINES=1_000_000  // page size for large-file pagination
function traceCreateChunk(lines,startIdx,showNums,opts){
  const searchTerms=opts?.searchTerms||[]
  const bookmarks=opts?.bookmarks||null
  const onBMToggle=opts?.onBookmarkToggle||null
  const cv=document.createElement('div')
  cv.dataset.start=startIdx
  cv.dataset.count=lines.length
  cv.style.cssText=`display:flex;min-width:100%;`
  if(showNums){
    const numsWrap=document.createElement('div')
    numsWrap.className='trace-nums'
    numsWrap.style.cssText=`flex-shrink:0;min-width:3.5em;background:#F3F2F1;border-right:1px solid #EDEBE9;user-select:none;-webkit-user-select:none;overflow:hidden;font-family:Consolas,monospace;font-size:11px;${onBMToggle?'cursor:pointer;':''}`
    const parts=[]
    for(let i=0;i<lines.length;i++){
      const abs=startIdx+i
      const marked=bookmarks?.has(abs)
      parts.push(`<div data-li="${abs}" style="height:${_TRACE_LH}px;line-height:${_TRACE_LH}px;text-align:right;padding:0 8px 0 4px;${marked?'background:#0078D4;color:#fff;':'color:#A19F9D;'}">${abs+1}</div>`)
    }
    numsWrap.innerHTML=parts.join('')
    if(onBMToggle)numsWrap.addEventListener('click',e=>{const d=e.target.closest('[data-li]');if(d)onBMToggle(parseInt(d.dataset.li))})
    cv.appendChild(numsWrap)
  }
  const pre=document.createElement('pre')
  pre.style.cssText=`flex:1;min-width:max-content;margin:0;padding:0 10px;font-family:Consolas,monospace;font-size:11px;line-height:${_TRACE_LH}px;white-space:pre;color:#000;`
  if(searchTerms.length){
    pre.innerHTML=lines.map(line=>{
      let s=escHtml(line)
      for(const t of searchTerms){
        const tt=typeof t==='string'?t.trim():t.text
        const bg=typeof t==='string'?'#FFD700':t.bg
        const fgColor=typeof t==='string'?'#000':(t.fg||'#000')
        if(!tt)continue
        try{s=s.replace(new RegExp(tt.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'gi'),m=>`<mark style="background:${bg};color:${fgColor};">${m}</mark>`)}catch(e){}
      }
      return s
    }).join('\n')
  }else{pre.textContent=lines.join('\n')}
  cv.appendChild(pre)
  cv.addEventListener('contextmenu',e=>{
    const vf=traceExplState.viewingFile
    if(!vf?._displayOrigIndices)return
    e.preventDefault()
    const rect=cv.getBoundingClientRect()
    const localIdx=Math.max(0,Math.min(lines.length-1,Math.floor((e.clientY-rect.top)/_TRACE_LH)))
    const origIdx=vf._displayOrigIndices[startIdx+localIdx]
    if(origIdx!=null)showTraceLineCtxMenu(origIdx,e.clientX,e.clientY)
  })
  return cv
}

// ── DateTime Picker (singleton, shared by all filter headers) ─────────────────
let _dtPicker=null
let _dtPickerState=null  // { viewY,viewMo,selY,selMo,selD,selH,selM,selS,minP,maxP,onConfirm }

function _dtParseTs(s){
  if(!s)return null
  const m=String(s).match(/(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})/)
  return m?{y:+m[1],mo:+m[2],d:+m[3],h:+m[4],mi:+m[5],s:+m[6]}:null
}
function _dtPad(n){return String(n).padStart(2,'0')}
function _dtDateStr(y,mo,d){return `${y}-${_dtPad(mo)}-${_dtPad(d)}`}

function _dtPickerShow(anchorEl,currentVal,minTs,maxTs,onConfirm){
  const cur=_dtParseTs(currentVal)
  const minP=_dtParseTs(minTs)
  const maxP=_dtParseTs(maxTs)
  const now=new Date()
  const sy=cur?.y??minP?.y??now.getFullYear()
  const smo=cur?.mo??minP?.mo??(now.getMonth()+1)
  const sd=cur?.d??minP?.d??1
  _dtPickerState={viewY:sy,viewMo:smo,selY:sy,selMo:smo,selD:sd,
    selH:cur?.h??0,selM:cur?.mi??0,selS:cur?.s??0,
    minP,maxP,onConfirm}
  if(!_dtPicker){
    _dtPicker=document.createElement('div')
    _dtPicker.id='dt-picker-popup'
    _dtPicker.style.cssText='position:fixed;z-index:9999;background:#fff;border:1px solid #C8C6C4;border-radius:4px;box-shadow:0 4px 20px rgba(0,0,0,0.22);font-family:inherit;font-size:12px;min-width:264px;user-select:none;'
    document.body.appendChild(_dtPicker)
    document.addEventListener('mousedown',e=>{
      if(_dtPicker&&_dtPicker.style.display!=='none'&&!_dtPicker.contains(e.target)&&!e.target.closest('.dt-cal-btn'))
        _dtPickerHide()
    },true)
  }
  _dtPickerRender()
  _dtPicker.style.display='block'
  const r=anchorEl.getBoundingClientRect()
  _dtPicker.style.left=r.left+'px'
  _dtPicker.style.top=(r.bottom+4)+'px'
  requestAnimationFrame(()=>{
    const pr=_dtPicker.getBoundingClientRect()
    if(pr.right>window.innerWidth-8)_dtPicker.style.left=Math.max(4,window.innerWidth-pr.width-8)+'px'
    if(pr.bottom>window.innerHeight-8)_dtPicker.style.top=(r.top-pr.height-4)+'px'
  })
}
function _dtPickerHide(){
  if(_dtPicker)_dtPicker.style.display='none'
  _dtPickerState=null
}
function _dtPickerNav(dir){
  if(!_dtPickerState)return
  let mo=_dtPickerState.viewMo+dir,y=_dtPickerState.viewY
  if(mo<1){mo=12;y--}else if(mo>12){mo=1;y++}
  _dtPickerState.viewY=y;_dtPickerState.viewMo=mo
  _dtPickerRender()
}
function _dtPickerSelDay(y,mo,d){
  if(!_dtPickerState)return
  _dtPickerState.selY=y;_dtPickerState.selMo=mo;_dtPickerState.selD=d
  _dtPickerState.viewY=y;_dtPickerState.viewMo=mo
  _dtPickerRender()
}
function _dtPickerTimeChg(){
  if(!_dtPickerState)return
  const clamp=(id,mn,mx)=>Math.max(mn,Math.min(mx,parseInt(document.getElementById(id)?.value||0,10)||0))
  _dtPickerState.selH=clamp('dtp-h',0,23)
  _dtPickerState.selM=clamp('dtp-m',0,59)
  _dtPickerState.selS=clamp('dtp-s',0,59)
}
function _dtPickerApply(){
  if(!_dtPickerState)return
  const st=_dtPickerState
  // read current time inputs (user may have typed without triggering oninput)
  const h=parseInt(document.getElementById('dtp-h')?.value||0,10)||0
  const m=parseInt(document.getElementById('dtp-m')?.value||0,10)||0
  const s=parseInt(document.getElementById('dtp-s')?.value||0,10)||0
  const val=`${_dtDateStr(st.selY,st.selMo,st.selD)} ${_dtPad(Math.max(0,Math.min(23,h)))}:${_dtPad(Math.max(0,Math.min(59,m)))}:${_dtPad(Math.max(0,Math.min(59,s)))}`
  const cb=st.onConfirm
  _dtPickerHide()
  if(cb)cb(val)
}
function _dtPickerRender(){
  if(!_dtPicker||!_dtPickerState)return
  const st=_dtPickerState
  const MONTHS=['January','February','March','April','May','June','July','August','September','October','November','December']
  const DAYS=['Mo','Tu','We','Th','Fr','Sa','Su']
  const firstDow=new Date(st.viewY,st.viewMo-1,1).getDay() // 0=Sun
  const startCol=(firstDow+6)%7 // 0=Mon
  const daysInMo=new Date(st.viewY,st.viewMo,0).getDate()
  const minStr=st.minP?_dtDateStr(st.minP.y,st.minP.mo,st.minP.d):null
  const maxStr=st.maxP?_dtDateStr(st.maxP.y,st.maxP.mo,st.maxP.d):null
  const nStyle='width:34px;text-align:center;border:1px solid #C8C6C4;border-radius:2px;padding:2px 0;font-size:12px;font-family:inherit;'
  let cells=''
  for(let i=0;i<startCol;i++)cells+=`<div></div>`
  for(let d=1;d<=daysInMo;d++){
    const ds=_dtDateStr(st.viewY,st.viewMo,d)
    const dis=(minStr&&ds<minStr)||(maxStr&&ds>maxStr)
    const sel=st.selY===st.viewY&&st.selMo===st.viewMo&&st.selD===d
    const css=dis?'color:#C8C6C4;cursor:default;'
      :sel?'background:#0078D4;color:#fff;font-weight:600;border-radius:3px;cursor:pointer;'
      :'color:#323130;cursor:pointer;border-radius:3px;'
    cells+=`<div style="text-align:center;padding:3px 0;${css}"${dis?'':` onclick="_dtPickerSelDay(${st.viewY},${st.viewMo},${d})"`}>${d}</div>`
  }
  _dtPicker.innerHTML=
    `<div style="display:flex;align-items:center;justify-content:space-between;padding:7px 10px;background:#F3F2F1;border-bottom:1px solid #EDEBE9;border-radius:4px 4px 0 0;">`+
      `<button onclick="_dtPickerNav(-1)" style="background:none;border:none;cursor:pointer;font-size:14px;padding:0 6px;color:#323130;line-height:1;" title="Previous month">◀</button>`+
      `<span style="font-weight:600;font-size:12px;color:#323130;">${MONTHS[st.viewMo-1]} ${st.viewY}</span>`+
      `<button onclick="_dtPickerNav(1)" style="background:none;border:none;cursor:pointer;font-size:14px;padding:0 6px;color:#323130;line-height:1;" title="Next month">▶</button>`+
    `</div>`+
    `<div style="padding:6px 10px 2px;">`+
      `<div style="display:grid;grid-template-columns:repeat(7,1fr);margin-bottom:3px;">`+
        DAYS.map(d=>`<div style="text-align:center;font-size:10px;color:#A19F9D;padding:2px 0;">${d}</div>`).join('')+
      `</div>`+
      `<div style="display:grid;grid-template-columns:repeat(7,1fr);">${cells}</div>`+
    `</div>`+
    `<div style="display:flex;align-items:center;gap:4px;padding:6px 10px;border-top:1px solid #EDEBE9;">`+
      `<span style="font-size:11px;color:#605E5C;min-width:30px;">Time</span>`+
      `<input id="dtp-h" type="number" min="0" max="23" value="${_dtPad(st.selH)}" style="${nStyle}" oninput="_dtPickerTimeChg()">`+
      `<span style="color:#605E5C;">:</span>`+
      `<input id="dtp-m" type="number" min="0" max="59" value="${_dtPad(st.selM)}" style="${nStyle}" oninput="_dtPickerTimeChg()">`+
      `<span style="color:#605E5C;">:</span>`+
      `<input id="dtp-s" type="number" min="0" max="59" value="${_dtPad(st.selS)}" style="${nStyle}" oninput="_dtPickerTimeChg()">`+
    `</div>`+
    `<div style="display:flex;justify-content:flex-end;gap:6px;padding:6px 10px 8px;border-top:1px solid #EDEBE9;">`+
      `<button onclick="_dtPickerHide()" style="padding:3px 12px;font-size:11px;border:1px solid #C8C6C4;border-radius:2px;background:#fff;cursor:pointer;font-family:inherit;">Cancel</button>`+
      `<button onclick="_dtPickerApply()" style="padding:3px 12px;font-size:11px;background:#0078D4;color:#fff;border:none;border-radius:2px;cursor:pointer;font-family:inherit;">Apply</button>`+
    `</div>`
}

// ── Color utility ─────────────────────────────────────────────────────────────
function _isDarkColor(hex){
  if(!hex||hex[0]!=='#'||hex.length<7)return true
  const r=parseInt(hex.slice(1,3),16),g=parseInt(hex.slice(3,5),16),b=parseInt(hex.slice(5,7),16)
  return(r*299+g*587+b*114)/1000<128
}
// ── Term color picker popup ───────────────────────────────────────────────────
function _showTermColorPicker(anchorEl,termText,curBg,curFg,onSet){
  document.getElementById('_tcp')?.remove()
  const BG_COL=['#808080','#605E5C','#A19F9D','#323130','#000000','#FAF9F8',
    '#C50F1F','#E74856','#FF4444','#CA5010','#FF8C00','#FFAA44',
    '#107C10','#498205','#BAD80A','#008272','#038387','#0078D4',
    '#0057B8','#9600FF','#8764B8','#881798','#E3008C','#FFD700']
  const FG_COL=['#FFFFFF','#FAF9F8','#000000','#323130','#FFD700','#FF4444','#BAD80A','#00B4D8']
  let _bg=curBg||'#808080',_fg=curFg||null
  const pop=document.createElement('div');pop.id='_tcp'
  pop.style.cssText='position:fixed;z-index:99999;background:#fff;border:1px solid #EDEBE9;border-radius:4px;box-shadow:0 4px 16px rgba(0,0,0,.2);padding:10px 12px;width:230px;font-size:11px;font-family:inherit;'
  const prev=document.createElement('div')
  prev.style.cssText='padding:3px 10px;border-radius:3px;text-align:center;margin-bottom:8px;font-size:11px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;'
  function updPrev(){prev.style.background=_bg;prev.style.color=_fg||(_isDarkColor(_bg)?'#fff':'#323130');prev.textContent=termText||'preview'}
  updPrev();pop.appendChild(prev)
  function mkSec(label,initColor,palette,onPick){
    const sec=document.createElement('div');sec.style.cssText='margin-bottom:8px;'
    const hd=document.createElement('div');hd.style.cssText='font-size:10px;font-weight:700;color:#605E5C;margin-bottom:4px;text-transform:uppercase;letter-spacing:.5px;';hd.textContent=label;sec.appendChild(hd)
    const grid=document.createElement('div');grid.style.cssText='display:flex;flex-wrap:wrap;gap:3px;margin-bottom:5px;'
    for(const c of palette){
      const sw=document.createElement('div');sw.title=c
      sw.style.cssText=`width:20px;height:20px;border-radius:3px;background:${c};cursor:pointer;border:2px solid transparent;box-sizing:border-box;flex-shrink:0;`
      sw.onmouseover=()=>sw.style.borderColor='#0078D4'
      sw.onmouseout=()=>sw.style.borderColor='transparent'
      sw.onmousedown=e=>{e.preventDefault();hexIn.value=c;hexPrev.style.background=c;onPick(c)}
      grid.appendChild(sw)
    }
    const row=document.createElement('div');row.style.cssText='display:flex;align-items:center;gap:5px;'
    const hexIn=document.createElement('input');hexIn.type='text';hexIn.value=initColor||''
    hexIn.placeholder='#rrggbb'
    hexIn.style.cssText='flex:1;font-size:11px;padding:2px 5px;border:1px solid #C8C6C4;border-radius:2px;font-family:Consolas,monospace;'
    const hexPrev=document.createElement('div');hexPrev.style.cssText=`width:20px;height:20px;border-radius:3px;background:${initColor||'#808080'};border:1px solid rgba(0,0,0,.12);flex-shrink:0;`
    hexIn.oninput=()=>{const v=hexIn.value.trim();if(/^#[0-9a-fA-F]{6}$/.test(v)){hexPrev.style.background=v;onPick(v)}}
    row.appendChild(hexIn);row.appendChild(hexPrev);sec.appendChild(grid);sec.appendChild(row)
    return sec
  }
  pop.appendChild(mkSec('Background',_bg,BG_COL,v=>{_bg=v;updPrev()}))
  pop.appendChild(mkSec('Text color',_fg||'',FG_COL,v=>{_fg=v;updPrev()}))
  const btnRow=document.createElement('div');btnRow.style.cssText='display:flex;justify-content:flex-end;gap:6px;margin-top:6px;'
  const cancelBtn=document.createElement('button');cancelBtn.textContent='Cancel'
  cancelBtn.style.cssText='padding:3px 10px;font-size:11px;background:#fff;color:#323130;border:1px solid #C8C6C4;border-radius:2px;cursor:pointer;font-family:inherit;'
  cancelBtn.onmousedown=e=>{e.preventDefault();pop.remove()}
  const applyBtn2=document.createElement('button');applyBtn2.textContent='Apply'
  applyBtn2.style.cssText='padding:3px 10px;font-size:11px;background:#0078D4;color:#fff;border:none;border-radius:2px;cursor:pointer;font-family:inherit;'
  applyBtn2.onmousedown=e=>{e.preventDefault();pop.remove();onSet(_bg,_fg||null)}
  btnRow.appendChild(cancelBtn);btnRow.appendChild(applyBtn2);pop.appendChild(btnRow)
  document.body.appendChild(pop)
  const r=anchorEl.getBoundingClientRect()
  pop.style.left=Math.max(4,Math.min(r.left,window.innerWidth-240))+'px'
  pop.style.top=(r.bottom+4)+'px'
  requestAnimationFrame(()=>{const pr=pop.getBoundingClientRect();if(pr.bottom>window.innerHeight-4)pop.style.top=(r.top-pr.height-4)+'px'})
  const hide=e=>{if(!pop.contains(e.target)){pop.remove();document.removeEventListener('mousedown',hide)}}
  setTimeout(()=>document.addEventListener('mousedown',hide),0)
}
// ── Chip input widget ─────────────────────────────────────────────────────────
// Replaces plain <input> for filter terms. Delimiter: ;  Returns {getValue,setValue}
function _buildChipInput(wrapperEl,onChange){
  wrapperEl.style.cssText='display:flex;flex-wrap:wrap;align-items:center;gap:3px;padding:2px 5px;border:1px solid #C8C6C4;border-radius:2px;background:#fff;min-height:26px;cursor:text;box-sizing:border-box;'
  let _terms=[]
  function _mkChip(i){
    const t=_terms[i],bg=t.bg||'#808080',fg=t.fg||(_isDarkColor(bg)?'#fff':'#323130')
    const chip=document.createElement('span')
    chip.style.cssText=`display:inline-flex;align-items:center;gap:2px;padding:1px 7px 1px 8px;border-radius:3px;font-size:11px;background:${bg};color:${fg};font-family:inherit;cursor:default;user-select:none;white-space:nowrap;flex-shrink:0;max-width:280px;`
    const lbl=document.createElement('span');lbl.textContent=t.text;lbl.style.cssText='overflow:hidden;text-overflow:ellipsis;'
    const del=document.createElement('span');del.textContent='✕';del.title='Remove'
    del.style.cssText='cursor:pointer;opacity:.6;font-size:10px;margin-left:4px;line-height:1;flex-shrink:0;'
    del.onmousedown=e=>{e.preventDefault();e.stopPropagation();_terms.splice(i,1);_renderChips();onChange?.(getValue())}
    chip.appendChild(lbl);chip.appendChild(del)
    chip.addEventListener('dblclick',e=>{
      e.preventDefault();e.stopPropagation()
      const editInp=document.createElement('input')
      editInp.type='text';editInp.value=t.text
      editInp.style.cssText=`border:none;outline:2px solid #0078D4;border-radius:3px;font-size:11px;font-family:inherit;background:${bg};color:${fg};padding:1px 7px;min-width:60px;width:${Math.max(60,t.text.length*8)}px;`
      chip.replaceWith(editInp);editInp.focus();editInp.select()
      let _done=false
      const _commit=()=>{
        if(_done)return;_done=true
        const v=editInp.value.trim().replace(/;/g,'').trim()
        if(v)_terms[i]={..._terms[i],text:v};else _terms.splice(i,1)
        _renderChips();onChange?.(getValue())
      }
      const _cancel=()=>{if(_done)return;_done=true;_renderChips()}
      editInp.addEventListener('keydown',ev=>{
        if(ev.key==='Enter'||ev.key===';'||ev.key==='Tab'){ev.preventDefault();_commit()}
        else if(ev.key==='Escape'){ev.preventDefault();_cancel()}
      })
      editInp.addEventListener('blur',_commit)
    })
    chip.addEventListener('contextmenu',e=>{
      e.preventDefault();e.stopPropagation()
      _showTermColorPicker(chip,t.text,t.bg,t.fg,(newBg,newFg)=>{
        _terms[i]={..._terms[i],bg:newBg,fg:newFg};_renderChips();onChange?.(getValue())
      })
    })
    return chip
  }
  const _inp=document.createElement('input');_inp.type='text'
  _inp.style.cssText='border:none;outline:none;font-size:11px;font-family:inherit;min-width:80px;flex:1;padding:1px 0;background:transparent;color:inherit;'
  function _renderChips(){
    while(wrapperEl.firstChild!==_inp)wrapperEl.removeChild(wrapperEl.firstChild)
    for(let i=_terms.length-1;i>=0;i--)wrapperEl.insertBefore(_mkChip(i),wrapperEl.firstChild)
    _inp.placeholder=_terms.length?'':'type term, press ; to add'
  }
  wrapperEl.appendChild(_inp)
  wrapperEl.onclick=e=>{if(e.target===wrapperEl)_inp.focus()}
  _inp.addEventListener('keydown',e=>{
    if(e.key===';'||e.key==='Enter'){
      e.preventDefault()
      const txt=_inp.value.trim().replace(/;/g,'').trim()
      if(txt){_terms.push({text:txt,bg:'#808080',fg:null});_renderChips();_inp.value='';onChange?.(getValue())}
    }else if(e.key==='Backspace'&&!_inp.value&&_terms.length){
      _terms.pop();_renderChips();onChange?.(getValue())
    }
  })
  _inp.addEventListener('paste',e=>{
    setTimeout(()=>{
      const v=_inp.value
      if(v.includes(';')||v.includes(',')){
        for(const t of traceParseTerms(v))_terms.push(t)
        _inp.value='';_renderChips();onChange?.(getValue())
      }
    },0)
  })
  function getValue(){
    const inpTxt=_inp.value.trim().replace(/;/g,'').trim()
    const all=inpTxt?[..._terms,{text:inpTxt,bg:'#808080',fg:null}]:_terms
    return all.length?traceSerializeTerms(all):''
  }
  function setValue(str){
    _terms=str?.trim()?traceParseTerms(str.trim()):[]
    _inp.value='';_renderChips()
  }
  return{getValue,setValue}
}
// ── Shared file-filter header (toolbar + collapsible panel) ──────────────────
// Returns { getState, setState, setInfo, setNavVisible, setFirstLastTs, setFilterBtnActive, loadMoreBtn }
// opts: { firstTs, lastTs, initialState, onApply, onClear, getPresets }
function _buildFileFilterHeader(listEl,opts){
  opts=opts||{}
  const btnStyle='padding:2px 10px;font-size:11px;font-family:inherit;border-radius:2px;cursor:pointer;'
  const inpStyle='font-size:11px;padding:2px 5px;border:1px solid #C8C6C4;border-radius:2px;font-family:inherit;width:180px;'
  const calBtnStyle='background:none;border:none;cursor:pointer;font-size:13px;padding:0 3px;color:#605E5C;line-height:1;vertical-align:middle;'

  let _firstTs=opts.firstTs||null
  let _lastTs=opts.lastTs||null

  // ── Toolbar ───────────────────────────────────────────────────────────────
  const toolbar=document.createElement('div')
  toolbar.style.cssText='padding:4px 14px;background:#F3F2F1;border-bottom:1px solid #EDEBE9;display:flex;align-items:center;gap:6px;flex-shrink:0;'

  const filterBtn=document.createElement('button')
  filterBtn.style.cssText=btnStyle+'background:#fff;color:#323130;border:1px solid #C8C6C4;'
  filterBtn.textContent='🔍 Filter ▾'

  const navUp=document.createElement('button')
  navUp.style.cssText=btnStyle+'background:#fff;color:#323130;border:1px solid #C8C6C4;display:none;'
  navUp.title='Previous mark';navUp.textContent='▲'

  const navDown=document.createElement('button')
  navDown.style.cssText=btnStyle+'background:#fff;color:#323130;border:1px solid #C8C6C4;display:none;'
  navDown.title='Next mark';navDown.textContent='▼'

  const infoSpan=document.createElement('span')
  infoSpan.style.cssText='font-size:11px;color:#605E5C;margin-left:4px;'

  const loadMoreBtn=document.createElement('button')
  loadMoreBtn.style.cssText=btnStyle+'background:#EFF6FC;color:#0078D4;border:1px solid #0078D4;margin-left:4px;display:none;white-space:nowrap;'

  toolbar.appendChild(filterBtn);toolbar.appendChild(navUp);toolbar.appendChild(navDown)
  toolbar.appendChild(infoSpan);toolbar.appendChild(loadMoreBtn)
  listEl.appendChild(toolbar)

  // ── Filter panel ──────────────────────────────────────────────────────────
  const panel=document.createElement('div')
  panel.style.cssText='display:none;flex-direction:column;gap:5px;padding:7px 14px;background:#FAF9F8;border-bottom:1px solid #EDEBE9;flex-shrink:0;position:relative;z-index:4;'

  // Row 1: From / To with calendar buttons
  const row1=document.createElement('div')
  row1.style.cssText='display:flex;align-items:center;gap:6px;flex-wrap:wrap;'

  const fromInput=document.createElement('input')
  fromInput.type='text';fromInput.placeholder='YYYY-MM-DD HH:MM:SS';fromInput.style.cssText=inpStyle
  const fromCalBtn=document.createElement('button')
  fromCalBtn.className='dt-cal-btn';fromCalBtn.title='Pick date/time'
  fromCalBtn.style.cssText=calBtnStyle;fromCalBtn.textContent='📅'
  fromCalBtn.onclick=()=>_dtPickerShow(fromCalBtn,fromInput.value,_firstTs,_lastTs,v=>{fromInput.value=v})

  const toInput=document.createElement('input')
  toInput.type='text';toInput.placeholder='YYYY-MM-DD HH:MM:SS';toInput.style.cssText=inpStyle
  const toCalBtn=document.createElement('button')
  toCalBtn.className='dt-cal-btn';toCalBtn.title='Pick date/time'
  toCalBtn.style.cssText=calBtnStyle;toCalBtn.textContent='📅'
  toCalBtn.onclick=()=>_dtPickerShow(toCalBtn,toInput.value,_firstTs,_lastTs,v=>{toInput.value=v})

  const hintSpan=document.createElement('span')
  hintSpan.style.cssText='font-size:10px;color:#A19F9D;font-style:italic;margin-left:4px;'

  row1.appendChild(document.createElement('span')).outerHTML  // workaround: appendChild returns node
  const fromLbl=document.createElement('span');fromLbl.style.cssText='font-size:11px;color:#605E5C;min-width:34px;';fromLbl.textContent='From'
  row1.appendChild(fromLbl);row1.appendChild(fromInput);row1.appendChild(fromCalBtn)
  const toLbl=document.createElement('span');toLbl.style.cssText='font-size:11px;color:#605E5C;';toLbl.textContent='To'
  row1.appendChild(toLbl);row1.appendChild(toInput);row1.appendChild(toCalBtn)
  row1.appendChild(hintSpan)
  panel.appendChild(row1)

  // Row 2: Terms + presets + Apply/Clear + only-matches
  const row2=document.createElement('div')
  row2.style.cssText='display:flex;align-items:center;gap:6px;flex-wrap:wrap;'

  const termsLbl=document.createElement('span');termsLbl.style.cssText='font-size:11px;color:#605E5C;min-width:34px;';termsLbl.textContent='Terms'
  const chipWrapper=document.createElement('div')
  const chipInput=_buildChipInput(chipWrapper,null)
  chipWrapper.style.flex='1';chipWrapper.style.minWidth='180px'

  const presetSel=document.createElement('select')
  presetSel.style.cssText='font-size:11px;padding:2px 4px;border:1px solid #C8C6C4;border-radius:2px;font-family:inherit;color:#605E5C;background:#fff;cursor:pointer;'
  presetSel.title='Load preset filter'
  const defOpt=document.createElement('option');defOpt.value='';defOpt.textContent='📂 preset'
  presetSel.appendChild(defOpt)

  const applyBtn=document.createElement('button')
  applyBtn.style.cssText=btnStyle+'background:#0078D4;color:#fff;border:none;';applyBtn.textContent='Apply'
  const clearBtn=document.createElement('button')
  clearBtn.style.cssText=btnStyle+'background:#fff;color:#323130;border:1px solid #C8C6C4;';clearBtn.textContent='Clear'

  const onlyLbl=document.createElement('label')
  onlyLbl.style.cssText='font-size:11px;color:#605E5C;display:flex;align-items:center;gap:4px;cursor:pointer;margin-left:6px;'
  const onlyCb=document.createElement('input');onlyCb.type='checkbox';onlyCb.style.cssText='cursor:pointer;margin:0;'
  onlyLbl.appendChild(onlyCb);onlyLbl.appendChild(document.createTextNode(' Show only matching lines'))

  row2.appendChild(termsLbl);row2.appendChild(chipWrapper);row2.appendChild(presetSel)
  row2.appendChild(applyBtn);row2.appendChild(clearBtn);row2.appendChild(onlyLbl)
  panel.appendChild(row2)

  listEl.appendChild(panel)

  // ── Toggle ────────────────────────────────────────────────────────────────
  filterBtn.onclick=()=>{
    const open=panel.style.display==='flex'
    panel.style.display=open?'none':'flex'
    filterBtn.textContent=open?'🔍 Filter ▾':'🔍 Filter ▴'
  }

  // ── Preset loader ─────────────────────────────────────────────────────────
  let _loadedPresetName=null
  const loadPresets=()=>{
    while(presetSel.children.length>1)presetSel.removeChild(presetSel.lastChild)
    const filters=(opts.getPresets?opts.getPresets():window._hanaLensSettings?.customFilters)||[]
    for(const f of filters){
      if(!f.name||!f.content)continue
      const o=document.createElement('option');o.value=f.content;o.textContent=f.name
      presetSel.appendChild(o)
    }
  }
  loadPresets()
  presetSel.addEventListener('focus',loadPresets)
  presetSel.addEventListener('change',()=>{
    if(!presetSel.value)return
    _loadedPresetName=presetSel.options[presetSel.selectedIndex]?.text||null
    chipInput.setValue(presetSel.value)
    presetSel.value=''
    applyBtn.click()
  })

  // ── API ───────────────────────────────────────────────────────────────────
  function getState(){
    const termsStr=chipInput.getValue()
    return{
      filterFrom:fromInput.value.trim()||null,
      filterTo:toInput.value.trim()||null,
      searchTerms:termsStr?traceParseTerms(termsStr):[],
      termFilterOnly:onlyCb.checked
    }
  }
  function setState(st){
    fromInput.value=st.filterFrom||''
    toInput.value=st.filterTo||''
    chipInput.setValue(st.searchTerms?.length?traceSerializeTerms(st.searchTerms):'')
    onlyCb.checked=!!st.termFilterOnly
  }
  function setInfo(text){infoSpan.textContent=text}
  function setNavVisible(up,down){
    if(up!=null)navUp.style.display=up?'':'none'
    if(down!=null)navDown.style.display=down?'':'none'
  }
  function setFilterBtnActive(active){
    filterBtn.style.background=active?'#0078D4':'#fff'
    filterBtn.style.color=active?'#fff':'#323130'
    filterBtn.style.border=active?'none':'1px solid #C8C6C4'
  }
  function setFirstLastTs(firstTs,lastTs,hint){
    _firstTs=firstTs||_firstTs
    _lastTs=lastTs||_lastTs
    if(firstTs&&!fromInput.value)fromInput.value=firstTs.replace('T',' ')
    if(lastTs&&!toInput.value)toInput.value=lastTs.replace('T',' ')
    else if(firstTs&&!toInput.value)toInput.value=traceTimePlusMins(firstTs,30)
    if(hintSpan&&hint)hintSpan.textContent=hint
  }
  function openPanel(){
    panel.style.display='flex';filterBtn.textContent='🔍 Filter ▴'
  }

  applyBtn.onclick=()=>{
    if(opts.onApply)opts.onApply(getState())
    if(_loadedPresetName){
      const filters=window._hanaLensSettings?.customFilters||[]
      const preset=filters.find(f=>f.name===_loadedPresetName)
      if(preset){const nc=chipInput.getValue();if(preset.content!==nc){preset.content=nc;_autoSaveSettings()}}
    }
  }
  clearBtn.onclick=()=>{_loadedPresetName=null;if(opts.onClear)opts.onClear()}
  navUp.onclick=()=>{if(opts.onNavUp)opts.onNavUp()}
  navDown.onclick=()=>{if(opts.onNavDown)opts.onNavDown()}

  // Restore initial state if provided
  if(opts.initialState){
    setState(opts.initialState)
    if(opts.initialState.filterFrom||opts.initialState.filterTo||opts.initialState.searchTerms?.length||opts.initialState.termFilterOnly){
      openPanel();setFilterBtnActive(true)
    }
  }

  return{getState,setState,setInfo,setNavVisible,setFilterBtnActive,setFirstLastTs,openPanel,loadMoreBtn,navUp,navDown,filterBtn,infoSpan}
}

// ── Trace date/time filter + bookmarks ───────────────────────────────────────

function traceExtractTimestamp(line){
  const m=line.match(/\b(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})/)
  return m?m[1]+'T'+m[2]:null
}

function traceTimePlusMins(ts,mins){
  // ts: "YYYY-MM-DDTHH:MM:SS" → returns "YYYY-MM-DD HH:MM:SS" shifted by mins
  const [datePart,timePart]=ts.split('T')
  const [y,mo,d]=datePart.split('-').map(Number)
  const [h,mi,sec]=timePart.split(':').map(Number)
  const dt=new Date(Date.UTC(y,mo-1,d,h,mi+mins,sec))
  const pad=n=>String(n).padStart(2,'0')
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth()+1)}-${pad(dt.getUTCDate())} ${pad(dt.getUTCHours())}:${pad(dt.getUTCMinutes())}:${pad(dt.getUTCSeconds())}`
}

function traceNormalizeFilterVal(val){
  if(!val)return null
  // Accept "YYYY-MM-DD HH:MM:SS", "YYYY-MM-DDTHH:MM:SS", "YYYY-MM-DDTHH:MM", "YYYY-MM-DD"
  let s=val.trim().replace(' ','T')
  if(/^\d{4}-\d{2}-\d{2}$/.test(s))s+='T00:00:00'
  else if(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s))s+=':00'
  else if(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(s))s=s.slice(0,19)
  else return null
  return s  // "YYYY-MM-DDTHH:MM:SS" — string-sortable, same format as traceExtractTimestamp
}

function _addSelectionConstraint(list,wrapper){
  let _selPre=null,_savedTop=null
  wrapper.addEventListener('mousedown',e=>{
    if(e.button!==0)return
    _selPre=e.target.closest('pre')||null
    _savedTop=list.scrollTop
    if(_selPre)console.log('[sel] mousedown pre, scrollTop=',_savedTop)
  })
  const onMove=me=>{
    if(!(me.buttons&1)||!_selPre)return
    const s=window.getSelection();if(!s||!s.focusNode||s.isCollapsed)return
    const inWrapper=wrapper.contains(s.focusNode)&&s.focusNode!==wrapper
    if(inWrapper)return
    const fn=s.focusNode
    console.log('[sel] CLAMP — focusNode:',fn?.nodeName,'#'+(fn?.id||''),'cls='+(fn?.className||''),
      'inWrapper=',wrapper.contains(fn),'scrollTop=',list.scrollTop,'savedTop=',_savedTop,
      'offset=',s.focusOffset,'anchorPre=',_selPre?.dataset)
    const pos=_selPre.compareDocumentPosition(fn)
    console.log('[sel] compareDocPos=',pos,'PRECEDING=',(pos&Node.DOCUMENT_POSITION_PRECEDING)?'YES':'NO')
    try{
      if(pos&Node.DOCUMENT_POSITION_PRECEDING)s.extend(_selPre,0)
      else s.extend(_selPre,_selPre.childNodes.length)
    }catch(err){console.log('[sel] extend error:',err)}
    if(_savedTop!==null){
      console.log('[sel] restoring scrollTop',_savedTop,'(was',list.scrollTop,')')
      list.scrollTop=_savedTop
    }
  }
  document.addEventListener('mousemove',onMove)
  wrapper._selCleanup=()=>{_selPre=null;document.removeEventListener('mousemove',onMove)}
}

// ── Simple Ctrl+drag row selection — shared by messages viewer + availability ─
// Requires each selectable row element to have _rowIdx (int) and _origLine (str)
// set before calling. Returns cleanup(); also auto-cleans prior instance.
let _simpleSelCleanup = null
function _attachCtrlRowSelect(rowContainer, getText) {
  if (_simpleSelCleanup) { _simpleSelCleanup(); _simpleSelCleanup = null }
  let _ranges = []        // committed [{lo,hi}] — accumulate across drags
  let _curDrag = null     // in-progress drag {lo,hi}, not yet committed
  let _dragStart = null

  function _mergeRanges(arr) {
    if (!arr.length) return []
    const s = [...arr].sort((a,b) => a.lo - b.lo)
    const r = [{lo:s[0].lo, hi:s[0].hi}]
    for (let i = 1; i < s.length; i++) {
      const l = r[r.length-1]
      if (s[i].lo <= l.hi + 1) l.hi = Math.max(l.hi, s[i].hi)
      else r.push({lo:s[i].lo, hi:s[i].hi})
    }
    return r
  }
  function _rowFromEvent(e) {
    let el = e.target
    while (el && el.parentElement !== rowContainer) el = el.parentElement
    return (el && el.parentElement === rowContainer) ? el : null
  }
  function _allRanges() { return _curDrag ? [..._ranges, _curDrag] : _ranges }
  function _inRange(idx) { return _allRanges().some(r => idx >= r.lo && idx <= r.hi) }
  function _applyHighlight() {
    for (let el = rowContainer.firstElementChild; el; el = el.nextElementSibling) {
      if (el.style.display === 'none') continue
      const idx = el._rowIdx ?? -1
      el.style.background = _inRange(idx) ? 'rgba(0,120,212,0.12)' : ''
    }
    _updateBadge()
  }
  function _updateBadge() {
    let badge = document.getElementById('_tcs-badge')
    if (!badge) {
      badge = document.createElement('div'); badge.id = '_tcs-badge'
      badge.style.cssText = 'display:none;position:fixed;bottom:20px;right:20px;z-index:9999;background:#0078D4;color:#fff;font-size:11px;padding:6px 14px;border-radius:3px;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.2);user-select:none;'
      badge.title = 'Click to copy · Esc to clear'; badge.onclick = _doCopy; document.body.appendChild(badge)
    }
    const ar = _allRanges()
    if (ar.length) {
      const n = ar.reduce((s,r) => s + r.hi - r.lo + 1, 0)
      badge.style.display = 'block'; badge.textContent = `📋 ${n} line${n > 1 ? 's' : ''} selected · Ctrl+C · Esc`
    } else { badge.style.display = 'none' }
  }
  async function _doCopy() {
    if (!_ranges.length) return
    const texts = []
    for (let el = rowContainer.firstElementChild; el; el = el.nextElementSibling) {
      if (el.style.display === 'none') continue   // skip hidden rows (e.g. toggleAvailOk)
      const idx = el._rowIdx ?? -1
      if (_inRange(idx)) texts.push(getText(el))
    }
    if (!texts.length) return
    try {
      await navigator.clipboard.writeText(texts.join('\n'))
      const badge = document.getElementById('_tcs-badge')
      if (badge) { const o = badge.textContent; badge.textContent = '✓ Copied!'; badge.style.background = '#107C10'; setTimeout(() => { badge.textContent = o; badge.style.background = '#0078D4' }, 1200) }
    } catch (e) { alert('Copy to clipboard failed.') }
  }
  const onMD = e => {
    if (!e.ctrlKey || e.button !== 0) return
    const el = _rowFromEvent(e); if (!el) return
    e.preventDefault()
    _dragStart = el._rowIdx ?? -1; if (_dragStart < 0) return
    _curDrag = {lo:_dragStart, hi:_dragStart}; _applyHighlight()
  }
  const onMM = e => {
    if (!(e.buttons & 1) || _dragStart === null) return
    if (!e.ctrlKey) { _dragStart = null; _curDrag = null; _applyHighlight(); return }
    const el = _rowFromEvent(e); if (!el) return
    const idx = el._rowIdx ?? -1; if (idx < 0) return
    _curDrag = {lo:Math.min(_dragStart, idx), hi:Math.max(_dragStart, idx)}; _applyHighlight()
  }
  const onMU = () => {
    if (_dragStart === null) return
    if (_curDrag) _ranges = _mergeRanges([..._ranges, _curDrag])
    _dragStart = null; _curDrag = null; _applyHighlight()
  }
  const onKD = async e => {
    if (e.key === 'c' && e.ctrlKey && _ranges.length) { e.preventDefault(); await _doCopy() }
    else if (e.key === 'Escape') { _ranges = []; _curDrag = null; _dragStart = null; _applyHighlight() }
  }
  rowContainer.addEventListener('mousedown', onMD)
  document.addEventListener('mousemove', onMM)
  document.addEventListener('mouseup', onMU)
  document.addEventListener('keydown', onKD)
  _simpleSelCleanup = () => {
    rowContainer.removeEventListener('mousedown', onMD)
    document.removeEventListener('mousemove', onMM)
    document.removeEventListener('mouseup', onMU)
    document.removeEventListener('keydown', onKD)
    document.getElementById('_tcs-badge')?.remove()
    _simpleSelCleanup = null
  }
  return _simpleSelCleanup
}

function _addCtrlMultiSel(list,wrapper,vf){
  if(!vf._ctrlSelRanges)vf._ctrlSelRanges=[]
  // Fixed overlay in document.body — avoids position:sticky unreliability inside
  // flex+overflow containers, and avoids large absolute CSS pixel values that
  // Chrome's compositor stops rendering above ~8.4M px (2^23).
  // All highlight positions are viewport coordinates from getBoundingClientRect.
  const overlay=document.createElement('div')
  overlay.style.cssText='position:fixed;top:0;left:0;width:0;height:0;overflow:visible;pointer-events:none;z-index:9997;'
  document.body.appendChild(overlay)

  function _lc(){
    if(vf._jsDisplayLines?.length)return vf._jsDisplayLines.length
    if(vf._displayOrigIndices)return vf._displayOrigIndices.length
    const off=vf._lineOffset||0
    return Math.min(vf._lineCount-off,_TRACE_MAX_LINES)
  }

  function _lineFromEvent(e){
    let el=document.elementFromPoint(e.clientX,e.clientY)
    while(el&&el.parentElement!==wrapper)el=el.parentElement
    if(el&&el.parentElement===wrapper&&el.dataset.start!=null){
      const cr=el.getBoundingClientRect()
      const lineInChunk=Math.max(0,Math.floor((e.clientY-cr.top)/_TRACE_LH))
      const rawStart=parseInt(el.dataset.start)
      const lo=vf._lineOffset||0
      // Rust-backed segment: cv divs carry original-file indices (rawStart >= lo > 0).
      // Placeholder divs and JS-path cv divs carry display indices (rawStart < lo, or lo===0).
      const displayStart=lo>0&&rawStart>=lo?rawStart-lo:rawStart
      return Math.max(0,Math.min(_lc()-1,displayStart+lineInChunk))
    }
    const wr=wrapper.getBoundingClientRect()
    return Math.max(0,Math.min(_lc()-1,Math.floor((e.clientY-wr.top-8)/_TRACE_LH)))
  }

  function _mergeRanges(arr){
    if(!arr.length)return[]
    const s=[...arr].sort((a,b)=>a.start-b.start)
    const r=[{start:s[0].start,end:s[0].end}]
    for(let i=1;i<s.length;i++){const l=r[r.length-1];if(s[i].start<=l.end+1)l.end=Math.max(l.end,s[i].end);else r.push({start:s[i].start,end:s[i].end})}
    return r
  }

  function _renderOverlay(){
    const ranges=[...vf._ctrlSelRanges];if(_curDrag)ranges.push(_curDrag)
    overlay.innerHTML=''
    // wr.top is large-negative at deep scroll, but (8 + start*15 + wr.top) is
    // always a small viewport-relative number — exact in float64 arithmetic.
    const lr=list.getBoundingClientRect()
    const wr=wrapper.getBoundingClientRect()
    for(const{start,end}of ranges){
      const lineTop=8+start*_TRACE_LH+wr.top  // viewport y of line
      const lineBot=lineTop+(end-start+1)*_TRACE_LH
      // Clip to the list's visible area
      const visTop=Math.max(lineTop,lr.top)
      const visBot=Math.min(lineBot,lr.bottom)
      if(visTop>=visBot)continue
      const h=document.createElement('div')
      h.style.cssText=`position:absolute;left:${lr.left}px;width:${lr.width}px;top:${visTop}px;height:${visBot-visTop}px;background:rgba(0,120,212,0.15);border-left:3px solid rgba(0,120,212,0.5);pointer-events:none;`
      overlay.appendChild(h)
    }
    const total=vf._ctrlSelRanges.reduce((s,r)=>s+(r.end-r.start+1),0)
    let badge=document.getElementById('_tcs-badge')
    if(!badge){
      badge=document.createElement('div');badge.id='_tcs-badge'
      badge.style.cssText='display:none;position:fixed;bottom:20px;right:20px;z-index:9999;background:#0078D4;color:#fff;font-size:11px;padding:6px 14px;border-radius:3px;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.2);user-select:none;'
      badge.title='Click to copy · Esc to clear';badge.onclick=()=>_doCopy();document.body.appendChild(badge)
    }
    if(total>0){badge.style.display='block';badge.textContent=`📋 ${total} line${total>1?'s':''} selected · Ctrl+C · Esc`}
    else badge.style.display='none'
  }

  async function _doCopy(){
    if(!vf._ctrlSelRanges.length)return
    let lines=[]
    if(vf._rustBacked&&vf._path){
      const origIdxs=vf._ctrlSelRanges.flatMap(({start,end})=>{
        const r=[]
        for(let i=start;i<=end;i++){const orig=vf._displayOrigIndices?vf._displayOrigIndices[i]:(vf._lineOffset||0)+i;if(orig!=null)r.push(orig)}
        return r
      })
      try{lines=await invoke('trace_get_lines_at',{path:vf._path,indices:origIdxs})}catch(e){alert('Error fetching lines: '+e);return}
    }else{
      const src=vf._jsDisplayLines||[]
      for(const{start,end}of vf._ctrlSelRanges)for(let i=start;i<=end&&i<src.length;i++)lines.push(src[i])
    }
    if(!lines.length)return
    try{
      await navigator.clipboard.writeText(lines.join('\n'))
      const badge=document.getElementById('_tcs-badge')
      if(badge){const o=badge.textContent;badge.textContent='✓ Copied!';badge.style.background='#107C10';setTimeout(()=>{badge.textContent=o;badge.style.background='#0078D4'},1200)}
    }catch(e){alert('Copy to clipboard failed.')}
  }

  let _dragStart=null,_curDrag=null

  const onMD=e=>{
    if(!e.ctrlKey||e.button!==0)return
    e.preventDefault()
    _dragStart=_lineFromEvent(e);_curDrag={start:_dragStart,end:_dragStart};_renderOverlay()
  }
  const onMM=e=>{
    if(!(e.buttons&1)||_dragStart===null)return
    if(!e.ctrlKey){_dragStart=null;_curDrag=null;_renderOverlay();return}
    const cur=_lineFromEvent(e);_curDrag={start:Math.min(_dragStart,cur),end:Math.max(_dragStart,cur)};_renderOverlay()
  }
  const onMU=e=>{
    if(_dragStart===null)return
    if(_curDrag)vf._ctrlSelRanges=_mergeRanges([...vf._ctrlSelRanges,_curDrag])
    _dragStart=null;_curDrag=null;_renderOverlay()
  }
  const onKD=async e=>{
    if(e.key==='c'&&e.ctrlKey&&vf._ctrlSelRanges.length){e.preventDefault();await _doCopy()}
    else if(e.key==='Escape'){vf._ctrlSelRanges=[];_dragStart=null;_curDrag=null;_renderOverlay()}
  }
  const onScroll=()=>{if(vf._ctrlSelRanges.length||_curDrag)_renderOverlay()}
  wrapper.addEventListener('mousedown',onMD)
  document.addEventListener('mousemove',onMM)
  document.addEventListener('mouseup',onMU)
  document.addEventListener('keydown',onKD)
  list.addEventListener('scroll',onScroll)
  if(vf._ctrlSelRanges.length)_renderOverlay()
  wrapper._ctrlSelCleanup=()=>{
    wrapper.removeEventListener('mousedown',onMD)
    document.removeEventListener('mousemove',onMM)
    document.removeEventListener('mouseup',onMU)
    document.removeEventListener('keydown',onKD)
    list.removeEventListener('scroll',onScroll)
    overlay.remove()
    document.getElementById('_tcs-badge')?.remove()
  }
}

function _addTraceHScrollProxy(list,wrapper){
  const proxy=document.createElement('div')
  proxy.id='trace-h-scroll-proxy'
  proxy.style.cssText='position:sticky;bottom:0;overflow-x:scroll;overflow-y:hidden;height:12px;background:#F3F2F1;border-top:1px solid #EDEBE9;flex-shrink:0;'
  const spacer=document.createElement('div')
  spacer.style.cssText='height:1px;min-width:1px;'
  proxy.appendChild(spacer)
  list.appendChild(proxy)
  let _hs=false
  proxy.addEventListener('scroll',()=>{if(_hs)return;_hs=true;wrapper.scrollLeft=proxy.scrollLeft;_hs=false})
  wrapper.addEventListener('scroll',()=>{if(_hs)return;_hs=true;proxy.scrollLeft=wrapper.scrollLeft;_hs=false})
  const updateW=()=>{spacer.style.width=wrapper.scrollWidth+'px'}
  requestAnimationFrame(updateW)
  new ResizeObserver(updateW).observe(wrapper)
  new MutationObserver(updateW).observe(wrapper,{childList:true})
}

async function traceRenderFromLines(list,vf){
  document.getElementById('trace-file-wrap')?._selCleanup?.()
  document.getElementById('trace-file-wrap')?._ctrlSelCleanup?.()
  document.getElementById('trace-file-wrap')?.remove()
  document.getElementById('trace-h-scroll-proxy')?.remove()
  document.querySelectorAll('.trace-seg-nav').forEach(el=>el.remove())
  vf._ctrlSelRanges=[]
  const _lmb=document.getElementById('trace-load-more-btn');if(_lmb){_lmb.style.display='none';_lmb.style.color='#0078D4';_lmb.style.borderColor='#0078D4'}
  if(vf._traceObserver){vf._traceObserver.disconnect();vf._traceObserver=null}
  vf._traceAddChunks=null

  // ── Rust-backed path ──────────────────────────────────────────────────────
  if(vf._rustBacked&&vf._path){
    const from=traceNormalizeFilterVal(vf._filterFrom)
    const to=traceNormalizeFilterVal(vf._filterTo)
    const terms=vf._searchTerms||[]
    const termTexts=terms.map(t=>(typeof t==='string'?t:t.text)?.trim()).filter(Boolean)
    let displayIndices=null  // null = all lines (u32[] when filtered)

    if(from||to){
      try{
        displayIndices=await invoke('trace_search_time_range',{path:vf._path,fromTs:from||null,toTs:to||null})
      }catch(e){console.warn('[trace] time range search:',e)}
    }

    let termMatchOrigSet=null
    if(termTexts.length){
      try{
        const allMatches=await invoke('trace_search',{path:vf._path,terms:termTexts})
        termMatchOrigSet=new Set(allMatches)
        if(vf._termFilterOnly){
          displayIndices=displayIndices?displayIndices.filter(i=>termMatchOrigSet.has(i)):allMatches
        }
      }catch(e){console.warn('[trace] term search:',e)}
    }

    // Build relative term-match positions (for nav buttons)
    vf._termMatchLines=[]
    if(termMatchOrigSet){
      if(displayIndices){
        for(let r=0;r<displayIndices.length;r++){if(termMatchOrigSet.has(displayIndices[r]))vf._termMatchLines.push(r)}
      }else{
        const all=[...termMatchOrigSet].sort((a,b)=>a-b)
        vf._termMatchLines=_lineOffset?all.filter(i=>i>=_lineOffset):all
      }
    }else{
      vf._termMatchCursor=null
    }

    vf._displayOrigIndices=displayIndices
    const rawDisplayCount=displayIndices?displayIndices.length:vf._lineCount
    // Cap very large unfiltered files: browser scroll-height limit (~33M px = ~2.2M lines at 15px)
    // vf._traceSegmentOffset: user-chosen start line; undefined = auto (show last N lines)
    const _autoOffset=!displayIndices&&rawDisplayCount>_TRACE_MAX_LINES
    const _lineOffset=_autoOffset
      ?(vf._traceSegmentOffset!==undefined
        ?Math.max(0,Math.min(rawDisplayCount-_TRACE_MAX_LINES,vf._traceSegmentOffset))
        :rawDisplayCount-_TRACE_MAX_LINES)
      :0
    const displayCount=Math.min(rawDisplayCount-_lineOffset,_TRACE_MAX_LINES)
    const _linesBelow=rawDisplayCount-_lineOffset-displayCount
    vf._lineOffset=_lineOffset
    const totalStr=vf._lineCount.toLocaleString()
    const totalPages=_autoOffset?Math.ceil(rawDisplayCount/_TRACE_MAX_LINES):1
    const currentPage=_autoOffset?(_linesBelow===0?totalPages:Math.floor(_lineOffset/_TRACE_MAX_LINES)+1):1
    const pageStart=_lineOffset+1
    const pageEnd=_lineOffset+displayCount
    const _nearLimit=!displayIndices&&displayCount*_TRACE_LH>28_000_000
    let infoText=_autoOffset
      ?`Page ${currentPage} of ${totalPages}`
      :(_nearLimit?`⚠ ${displayCount.toLocaleString()} lines (large file — scroll may be imprecise)`
      :(displayIndices?`${displayCount.toLocaleString()} / ${totalStr} lines`:`${totalStr} lines`))
    const mCount=vf._termMatchLines.length
    const bmCount=vf._bookmarks?.size||0
    if(bmCount>0)infoText+=` · ${bmCount} bookmark${bmCount>1?'s':''}`
    else if(mCount>0)infoText+=` · ${mCount} match${mCount!==1?'es':''}`
    else if(terms.length)infoText+=` · 0 matches`

    const navUp=document.getElementById('trace-nav-up'),navDown=document.getElementById('trace-nav-down')
    const showNav=bmCount>0||mCount>0
    if(navUp)navUp.style.display=showNav?'':'none'
    if(navDown)navDown.style.display=showNav?'':'none'
    const bmCopyBtn=document.getElementById('_trace-bm-copy-btn')
    if(bmCopyBtn)bmCopyBtn.style.display=bmCount>0?'':'none'
    const infoEl=document.getElementById('trace-filter-info')
    if(infoEl)infoEl.textContent=infoText

    const showNums=true
    const wrapper=document.createElement('div')
    wrapper.id='trace-file-wrap'
    wrapper.style.cssText='display:flex;flex-direction:column;align-items:flex-start;overflow-x:auto;margin:8px 14px;padding:8px 0;background:#F8F8F7;border:1px solid #EDEBE9;border-radius:2px;user-select:none;'
    const opts={searchTerms:terms,bookmarks:vf._bookmarks||null,onBookmarkToggle:traceToggleBookmark}
    const p=vf._path  // capture for closures

    const lo=_lineOffset  // capture lineOffset in closures
    const observer=new IntersectionObserver(entries=>{
      for(const entry of entries){
        if(!entry.isIntersecting||entry.target._rendered)continue
        entry.target._rendered=true;observer.unobserve(entry.target)
        const el=entry.target
        const cs=parseInt(el.dataset.start),cc=parseInt(el.dataset.count)
        const req=displayIndices
          ?invoke('trace_get_lines_at',{path:p,indices:displayIndices.slice(cs,cs+cc)})
          :invoke('trace_get_lines',{path:p,from:lo+cs,count:cc})
        req.then(lines=>{if(el.isConnected)el.replaceWith(traceCreateChunk(lines,lo+cs,showNums,opts))}).catch(()=>{})
      }
    },{rootMargin:'1000px'})
    vf._traceObserver=observer

    for(let i=0;i<displayCount;i+=_TRACE_CHUNK){
      const count=Math.min(_TRACE_CHUNK,displayCount-i)
      const ph=document.createElement('div');ph.dataset.start=i;ph.dataset.count=count
      ph.style.cssText=`height:${count*_TRACE_LH}px;display:flex;min-width:100%;user-select:none;-webkit-user-select:none;position:relative;`;ph._rendered=false
      observer.observe(ph);wrapper.appendChild(ph)
    }

    vf._traceForceRender=(lineIdx)=>{
      const relIdx=lineIdx-lo
      const ci=Math.floor(relIdx/_TRACE_CHUNK)
      const ph=wrapper.children[ci]
      if(!ph)return
      ph._rendered=true;observer.unobserve(ph)
      const cs=parseInt(ph.dataset.start),cc=parseInt(ph.dataset.count)
      const req=displayIndices
        ?invoke('trace_get_lines_at',{path:p,indices:displayIndices.slice(cs,cs+cc)})
        :invoke('trace_get_lines',{path:p,from:lo+cs,count:cc})
      req.then(lines=>{if(ph.isConnected)ph.replaceWith(traceCreateChunk(lines,lo+cs,showNums,opts))}).catch(()=>{})
    }

    // ── Page navigation bars ──────────────────────────────────────────────────
    const _navBtn=(label,page,enabled)=>{
      const b=document.createElement('button')
      b.textContent=label
      b.style.cssText='font-size:11px;padding:2px 7px;cursor:pointer;border:1px solid #aaa;border-radius:3px;background:#fff;white-space:nowrap;'
      if(!enabled){b.disabled=true;b.style.opacity='0.4'}
      else b.onclick=()=>{
        vf._traceSegmentOffset=page===totalPages?undefined:(page-1)*_TRACE_MAX_LINES
        traceRenderFromLines(list,vf)
      }
      return b
    }
    const _makePageNav=(styleCss)=>{
      const bar=document.createElement('div')
      bar.className='trace-seg-nav'
      bar.style.cssText=styleCss
      bar.appendChild(_navBtn('⬆ Page 1',1,currentPage>1))
      bar.appendChild(_navBtn('◀ Prev',currentPage-1,currentPage>1))
      const lbl=document.createElement('span')
      lbl.style.cssText='white-space:nowrap;flex-shrink:0;'
      lbl.textContent=`Page ${currentPage} of ${totalPages} · lines ${pageStart.toLocaleString()}–${pageEnd.toLocaleString()} of ${totalStr}`
      bar.appendChild(lbl)
      bar.appendChild(_navBtn('Next ▶',currentPage+1,currentPage<totalPages))
      bar.appendChild(_navBtn('Last ▶▶',totalPages,currentPage<totalPages))
      return bar
    }
    // Top nav: injected into sticky header → stays visible while scrolling
    if(_autoOffset){
      const stickyHdr=document.getElementById('trace-sticky-hdr')
      if(stickyHdr)stickyHdr.appendChild(_makePageNav('background:#FFF4CE;border-top:1px solid #EDEBE9;padding:4px 14px;font-size:11px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;flex-shrink:0;'))
    }
    list.appendChild(wrapper)
    // Bottom nav: at end of content (only visible when scrolled to end)
    if(_linesBelow>0)list.appendChild(_makePageNav('background:#FFF4CE;border:1px solid #E8A735;border-radius:3px;margin:2px 14px 6px;padding:5px 10px;font-size:11px;display:flex;align-items:center;gap:6px;flex-shrink:0;flex-wrap:wrap;'))
    _addTraceHScrollProxy(list,wrapper)
    _addSelectionConstraint(list,wrapper)
    _addCtrlMultiSel(list,wrapper,vf)
    vf._jsDisplayLines=null
    if(_lineOffset>0&&vf._traceSegmentOffset===undefined)requestAnimationFrame(()=>{list.scrollTop=list.scrollHeight})
    return
  }

  // ── JS-backed path (fallback / non-Tauri) ────────────────────────────────
  const allLines=vf._lines||[]
  let displayLines=allLines
  let origIndices=null  // null = no filter (displayLines === allLines)
  let infoText=`${allLines.length.toLocaleString()} lines loaded`
  const from=traceNormalizeFilterVal(vf._filterFrom)
  const to=traceNormalizeFilterVal(vf._filterTo)
  if(from||to){
    let lastLineVisible=!from
    const filtered=[],idxMap=[]
    for(let i=0;i<allLines.length;i++){
      const line=allLines[i]
      const ts=traceExtractTimestamp(line)
      if(ts){const visible=(!from||ts>=from)&&(!to||ts<=to);lastLineVisible=visible}
      if(lastLineVisible){filtered.push(line);idxMap.push(i)}
    }
    displayLines=filtered;origIndices=idxMap
    infoText=`${displayLines.length.toLocaleString()} / ${allLines.length.toLocaleString()} lines`
  }
  const terms=vf._searchTerms||[]
  if(terms.length){
    vf._termMatchLines=[]
    for(let i=0;i<displayLines.length;i++){
      const lo=displayLines[i].toLowerCase()
      if(terms.some(t=>{const tt=(typeof t==='string'?t:t.text).trim().toLowerCase();return tt&&lo.includes(tt)}))vf._termMatchLines.push(i)
    }
  }else{
    vf._termMatchLines=[]
    vf._termMatchCursor=null
  }
  if(vf._termFilterOnly&&terms.length&&vf._termMatchLines.length){
    const matchSet=new Set(vf._termMatchLines)
    const filtered=[],idxMap=[]
    for(let i=0;i<displayLines.length;i++){
      if(matchSet.has(i)){filtered.push(displayLines[i]);idxMap.push(origIndices?origIndices[i]:i)}
    }
    displayLines=filtered;origIndices=idxMap
    vf._termMatchLines=displayLines.map((_,i)=>i)
    infoText=`${displayLines.length.toLocaleString()} / ${allLines.length.toLocaleString()} lines`
  }
  vf._displayOrigIndices=origIndices
  const navUp=document.getElementById('trace-nav-up'),navDown=document.getElementById('trace-nav-down')
  const bmCount=vf._bookmarks?.size||0
  const mCount=vf._termMatchLines?.length||0
  const showNav=bmCount>0||mCount>0
  if(navUp)navUp.style.display=showNav?'':'none'
  if(navDown)navDown.style.display=showNav?'':'none'
  const bmCopyBtn=document.getElementById('_trace-bm-copy-btn')
  if(bmCopyBtn)bmCopyBtn.style.display=bmCount>0?'':'none'
  let suffix=''
  if(bmCount>0)suffix=` · ${bmCount} bookmark${bmCount>1?'s':''}`
  else if(mCount>0)suffix=` · ${mCount} match${mCount!==1?'es':''}`
  else if(terms?.length)suffix=` · 0 matches`
  const info=document.getElementById('trace-filter-info')
  if(info)info.textContent=infoText+suffix
  const showNums=true
  const wrapper=document.createElement('div')
  wrapper.id='trace-file-wrap'
  wrapper.style.cssText='display:flex;flex-direction:column;align-items:flex-start;overflow-x:auto;margin:8px 14px;padding:8px 0;background:#F8F8F7;border:1px solid #EDEBE9;border-radius:2px;user-select:none;'
  const opts={searchTerms:terms,bookmarks:vf._bookmarks||null,onBookmarkToggle:traceToggleBookmark}
  const getLines=origIndices?()=>displayLines:()=>vf._lines
  const observer=new IntersectionObserver((entries)=>{
    for(const entry of entries){
      if(!entry.isIntersecting||entry.target._rendered)continue
      entry.target._rendered=true;observer.unobserve(entry.target)
      const start=parseInt(entry.target.dataset.start),count=parseInt(entry.target.dataset.count)
      entry.target.replaceWith(traceCreateChunk(getLines().slice(start,start+count),start,showNums,opts))
    }
  },{rootMargin:'1000px'})
  vf._traceObserver=observer
  function _addPlaceholders(linesArr,offset){
    for(let i=0;i<linesArr.length;i+=_TRACE_CHUNK){
      const count=Math.min(_TRACE_CHUNK,linesArr.length-i)
      const ph=document.createElement('div');ph.dataset.start=offset+i;ph.dataset.count=count
      ph.style.cssText=`height:${count*_TRACE_LH}px;display:flex;min-width:100%;user-select:none;-webkit-user-select:none;position:relative;`;ph._rendered=false
      observer.observe(ph);wrapper.appendChild(ph)
    }
  }
  _addPlaceholders(displayLines,0)
  vf._traceAddChunks=null
  vf._traceForceRender=(lineIdx)=>{
    const ci=Math.floor(lineIdx/_TRACE_CHUNK)
    const ph=wrapper.children[ci]
    if(ph&&!ph._rendered){
      ph._rendered=true;observer.unobserve(ph)
      const start=parseInt(ph.dataset.start),count=parseInt(ph.dataset.count)
      ph.replaceWith(traceCreateChunk(getLines().slice(start,start+count),start,showNums,opts))
    }
  }
  list.appendChild(wrapper)
  _addTraceHScrollProxy(list,wrapper)
  _addSelectionConstraint(list,wrapper)
  vf._jsDisplayLines=displayLines
  _addCtrlMultiSel(list,wrapper,vf)
  if(vf.offset<vf.fileSize){
    const btn=document.getElementById('trace-load-more-btn')
    if(btn){
      btn.textContent=`📥 ${formatBytes(vf.offset)} loaded · load rest (${formatBytes(vf.fileSize-vf.offset)})`
      btn.disabled=false;btn.style.display=''
      btn.onclick=async()=>{btn.disabled=true;await traceLoadAllRemaining()}
    }
  }
}

function traceSerializeTerms(terms){
  return terms.map(t=>{
    if(typeof t==='string')return t
    if(t.bg==='#808080'&&!t.fg)return t.text
    if(t.fg)return `${t.text}[[${t.bg},${t.fg}]]`
    return `${t.text}[[${t.bg}]]`
  }).join('; ')
}
function traceParseTerms(raw){
  if(!raw?.trim())return[]
  // Primary: semicolon-separated (no ambiguity with [[#BG,#FG]])
  if(raw.includes(';')){
    return raw.split(';').map(p=>p.trim()).filter(Boolean).map(cur=>{
      const m=cur.match(/^(.*?)\[\[([^\]]*)\]\]\s*$/)
      if(m){const colors=m[2].split(',').map(c=>c.trim());return{text:m[1].trim(),bg:colors[0]||'#808080',fg:colors[1]||null}}
      return{text:cur,bg:'#808080',fg:null}
    }).filter(t=>t.text)
  }
  // Legacy: comma-separated (backward compat with saved filters)
  const terms=[],parts=raw.split(',');let cur=''
  for(const p of parts){
    cur=cur?cur+','+p:p
    const opens=(cur.match(/\[\[/g)||[]).length,closes=(cur.match(/\]\]/g)||[]).length
    if(opens===closes){
      cur=cur.trim()
      if(cur){const m=cur.match(/^(.*?)\[\[([^\]]*)\]\]\s*$/);if(m){const colors=m[2].split(',').map(c=>c.trim());terms.push({text:m[1].trim(),bg:colors[0]||'#808080',fg:colors[1]||null})}else terms.push({text:cur,bg:'#808080',fg:null})}
      cur=''
    }
  }
  if(cur.trim())terms.push({text:cur.trim(),bg:'#808080',fg:null})
  return terms.filter(t=>t.text)
}
function traceApplyFilter(){
  // Delegate to filter header module (called from keyboard shortcuts etc.)
  traceExplState?._filterHdr?.filterBtn?.click()
  // filterBtn click only toggles panel; trigger the actual apply via onApply callback
  const fh=traceExplState?._filterHdr
  const vf=traceExplState?.viewingFile
  if(!fh||!vf)return
  const st=fh.getState()
  const timeChanged=st.filterFrom!==vf._filterFrom||st.filterTo!==vf._filterTo
  vf._filterFrom=st.filterFrom;vf._filterTo=st.filterTo
  vf._searchTerms=st.searchTerms;vf._termFilterOnly=st.termFilterOnly
  fh.setFilterBtnActive(!!(vf._filterFrom||vf._filterTo||vf._searchTerms.length||vf._termFilterOnly))
  if(timeChanged){if(vf._bookmarks)vf._bookmarks.clear();vf._bookmarkCursor=null}
  const list=document.getElementById('trace-list')
  if(list)traceRenderFromLines(list,vf)
}

function traceClearFilter(){
  const vf=traceExplState?.viewingFile
  if(!vf)return
  vf._filterFrom=null;vf._filterTo=null;vf._searchTerms=[];vf._termFilterOnly=false
  vf._termMatchLines=[];vf._termMatchCursor=null
  if(vf._bookmarks)vf._bookmarks.clear();vf._bookmarkCursor=null
  const fh=traceExplState?._filterHdr
  if(fh){fh.setState({filterFrom:null,filterTo:null,searchTerms:[],termFilterOnly:false});fh.setInfo('');fh.setFilterBtnActive(false)}
  const list=document.getElementById('trace-list')
  if(list)traceRenderFromLines(list,vf)
}

function traceToggleBookmark(absIdx){
  const vf=traceExplState?.viewingFile
  if(!vf||!vf._bookmarks)return
  if(vf._bookmarks.has(absIdx)){vf._bookmarks.delete(absIdx)}else{vf._bookmarks.add(absIdx)}
  const d=document.querySelector(`[data-li="${absIdx}"]`)
  if(d){
    const marked=vf._bookmarks.has(absIdx)
    d.style.background=marked?'#0078D4':''
    d.style.color=marked?'#fff':'#A19F9D'
  }
  const bmCount=vf._bookmarks.size
  const mCount=vf._termMatchLines?.length||0
  const navUp=document.getElementById('trace-nav-up'),navDown=document.getElementById('trace-nav-down')
  const showNav=bmCount>0||mCount>0
  if(navUp)navUp.style.display=showNav?'':'none'
  if(navDown)navDown.style.display=showNav?'':'none'
  const info=document.getElementById('trace-filter-info')
  if(info){
    const base=info.textContent.replace(/ · \d+ bookmark[s]?| · \d+ match(?:es)?| · 0 matches/g,'')
    let suffix=''
    if(bmCount>0)suffix=` · ${bmCount} bookmark${bmCount>1?'s':''}`
    else if(mCount>0)suffix=` · ${mCount} match${mCount!==1?'es':''}`
    else if(vf._searchTerms?.length)suffix=` · 0 matches`
    info.textContent=base+suffix
  }
  if(!vf._bookmarks.has(absIdx)&&vf._bookmarkCursor===absIdx)vf._bookmarkCursor=null
  const bmCopyBtn=document.getElementById('_trace-bm-copy-btn')
  if(bmCopyBtn)bmCopyBtn.style.display=bmCount>0?'':'none'
}

async function traceCopyBookmarks(){
  const vf=traceExplState?.viewingFile
  if(!vf||!vf._bookmarks?.size)return
  const sorted=[...vf._bookmarks].sort((a,b)=>a-b)
  let lines=[]
  if(vf._rustBacked&&vf._path){
    const origIdxs=sorted.map(i=>vf._displayOrigIndices?vf._displayOrigIndices[i]:(vf._lineOffset||0)+i).filter(x=>x!=null&&x>=0)
    try{lines=await invoke('trace_get_lines_at',{path:vf._path,indices:origIdxs})}catch(e){alert('Error fetching bookmark lines: '+e);return}
  }else{
    const src=vf._jsDisplayLines||vf._lines||[]
    lines=sorted.map(i=>src[i]).filter(l=>l!=null)
  }
  if(!lines.length)return
  try{
    await navigator.clipboard.writeText(lines.join('\n'))
    const btn=document.getElementById('_trace-bm-copy-btn')
    if(btn){const o=btn.textContent;btn.textContent='✓ Copied!';btn.style.background='#DFF6DD';btn.style.color='#107C10';btn.style.borderColor='#107C10';setTimeout(()=>{btn.textContent=o;btn.style.background='';btn.style.color='';btn.style.borderColor=''},1500)}
  }catch(e){alert('Copy to clipboard failed.')}
}

function traceBookmarkNav(dir){
  const vf=traceExplState?.viewingFile
  if(!vf)return
  const bmSize=vf._bookmarks?.size||0
  const matchLines=vf._termMatchLines||[]
  if(bmSize>0){
    const sorted=[...vf._bookmarks].sort((a,b)=>a-b)
    let idx
    if(vf._bookmarkCursor==null){idx=dir>0?0:sorted.length-1}
    else{const cur=sorted.indexOf(vf._bookmarkCursor);idx=cur<0?(dir>0?0:sorted.length-1):((cur+dir+sorted.length)%sorted.length)}
    vf._bookmarkCursor=sorted[idx]
    traceScrollToLine(vf._bookmarkCursor)
  } else if(matchLines.length>0){
    let idx
    if(vf._termMatchCursor==null){idx=dir>0?0:matchLines.length-1}
    else{const cur=matchLines.indexOf(vf._termMatchCursor);idx=cur<0?(dir>0?0:matchLines.length-1):((cur+dir+matchLines.length)%matchLines.length)}
    vf._termMatchCursor=matchLines[idx]
    traceScrollToLine(vf._termMatchCursor)
  }
}

function traceScrollToLine(absIdx){
  const list=document.getElementById('trace-list')
  const wrap=document.getElementById('trace-file-wrap')
  if(!list||!wrap)return
  // try to find the exact div first for precise positioning
  const d=document.querySelector(`[data-li="${absIdx}"]`)
  if(d){
    const top=d.getBoundingClientRect().top-list.getBoundingClientRect().top+list.scrollTop
    list.scrollTo({top:top-list.clientHeight/2,behavior:'smooth'})
    // flash outline
    d.style.outline='2px solid #FFD700'
    setTimeout(()=>{d.style.outline=''},800)
  } else {
    const lo=traceExplState.viewingFile?._lineOffset||0
    list.scrollTo({top:wrap.offsetTop+(absIdx-lo)*_TRACE_LH-list.clientHeight/2,behavior:'smooth'})
  }
}


async function scanConfigDir(s){
  const configDir=s.configDirHandle
  if(!configDir)return
  s.configFileHandles=[]
  const _subdirNames=[],_subdirSet=new Set(),_direct=new Set()
  try{for await(const[n,h]of configDir.entries()){if(h.kind==='file'&&n.endsWith('.ini')){s.configFileHandles.push({name:n,handle:h});_direct.add(n)}else if(h.kind==='directory'){_subdirNames.push(n);_subdirSet.add(n)}}}catch(e){}
  for(const fn of HANA_INI_FILES){if(!_direct.has(fn)){try{const fh=await configDir.getFileHandle(fn);s.configFileHandles.push({name:fn,handle:fh})}catch(e){}}}
  if(!_subdirSet.has('SYSTEMDB'))_subdirNames.push('SYSTEMDB')
  const _sm=s.label.match(/^(?:fullsysteminfodump_)?([A-Z][A-Z0-9]{1,})_/i)||s.label.match(/^([A-Z][A-Z0-9]{1,2})$/i)
  if(_sm){const sid=_sm[1].toUpperCase();if(sid!=='SYSTEMDB'){const g='DB_'+sid;if(!_subdirSet.has(g))_subdirNames.push(g)}}
  for(const sub of _subdirNames){
    try{
      const subH=await configDir.getDirectoryHandle(sub),sf=new Set()
      try{for await(const[fn,fh]of subH.entries()){if(fh.kind==='file'&&fn.endsWith('.ini')){s.configFileHandles.push({name:fn,handle:fh,tenant:sub});sf.add(fn)}}}catch(e){}
      for(const fn of HANA_INI_FILES){if(!sf.has(fn)){try{const fh=await subH.getFileHandle(fn);s.configFileHandles.push({name:fn,handle:fh,tenant:sub})}catch(e){}}}
    }catch(e){}
  }
  const _sk=new Set();s.configFileHandles=s.configFileHandles.filter(h=>{const k=(h.tenant||'')+'/'+h.name;return _sk.has(k)?false:(_sk.add(k),true)})
  s.configFileHandles.sort((a,b)=>a.name.localeCompare(b.name))
}

async function renderConfigContent(s, wrap){
  if(typeof BUNDLED_CONFIG_INI!=='undefined'&&!s._configRefLoaded){
    s.configRefData={}
    for(const [name,text] of Object.entries(BUNDLED_CONFIG_INI)){
      s.configRefData[name]=parseRefIni(text)
    }
    s._configRefLoaded=true
  } else if(Object.keys(s.configRefHandles||{}).length>0&&!s._configRefLoaded){
    s.configRefData={}
    for(const[name,handle]of Object.entries(s.configRefHandles)){
      try{const f=await handle.getFile();s.configRefData[name]=parseRefIni(await f.text())}catch(e){}
    }
    s._configRefLoaded=true
  }
  const hasRef=Object.keys(s.configRefData||{}).length>0
  const mode=s.configViewMode||'pure'
  const tenantName=s.configFileHandles[0]?.tenant
  const tenantHint=tenantName?` &nbsp;·&nbsp; <strong>${escHtml(tenantName)}</strong>`:''
  const btnStyle=(active)=>`padding:5px 14px;border:none;background:${active?'#0078D4':'#fff'};color:${active?'#fff':'#323130'};cursor:pointer;font-family:inherit;font-size:12px;`
  const parts=[]
  parts.push(`<div style="margin-bottom:14px;display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
    <div style="display:flex;border:1px solid #EDEBE9;border-radius:2px;overflow:hidden;">
      <button onclick="configToggleView('explained')" style="${btnStyle(mode==='explained')}">Explained</button>
      <button onclick="configToggleView('pure')" style="${btnStyle(mode==='pure')}border-left:1px solid #EDEBE9;">Pure</button>
    </div>
    ${mode==='explained'&&hasRef?`<span style="font-size:12px;color:#605E5C;">📚 <a href="https://help.sap.com/docs/SAP_HANA_PLATFORM/009e68bc5f3c440cb31823a3ec4bb95b/4b4d88980622427ab2d6ca8c05448166.html?locale=en-US" target="_blank" style="color:#0078D4;text-decoration:underline;">SAP HANA Parameter Reference</a>${tenantHint}</span>`:''}
    <button onclick="configShowCopyModal()" style="padding:5px 14px;background:#F3F2F1;color:#323130;border:1px solid #EDEBE9;border-radius:2px;font-family:inherit;font-size:12px;cursor:pointer;">📋 Copy config</button>
  </div>`)
  if(mode==='explained'){
    if(!hasRef){
      parts.push(`<div style="margin:24px 0;padding:20px;background:#F3F2F1;border:1px solid #EDEBE9;border-radius:4px;text-align:center;">
        <div style="color:#605E5C;font-size:13px;margin-bottom:12px;">No reference data available. Select a reference folder to enable the Explained view.</div>
        <button onclick="configPickRefFolder()" style="padding:7px 16px;background:#0078D4;color:#fff;border:none;border-radius:2px;cursor:pointer;font-family:inherit;font-size:13px;">📁 Load reference folder…</button>
      </div>`)
    } else {
      for(const{name,handle,content}of s.configFileHandles){
        try{const text=content!==undefined?content:(await (await handle.getFile()).text());parts.push(renderIniFile(name,text))}catch(e){}
      }
    }
  } else {
    for(const{name,handle,content}of s.configFileHandles){
      try{
        const text=content!==undefined?content:(await (await handle.getFile()).text())
        parts.push(`<div class="card" style="margin-bottom:18px;"><div class="card-title">📄 ${escHtml(name)}</div><div class="card-body" style="padding:0;overflow-x:auto;"><pre style="margin:0;padding:10px 12px;font-family:Consolas,monospace;font-size:11px;line-height:1.4;white-space:pre;color:#323130;">${escHtml(text)}</pre></div></div>`)
      }catch(e){}
    }
  }
  wrap.innerHTML=parts.join('')
}

async function configToggleView(mode){
  const s=activeSess()
  if(!s) return
  s.configViewMode=mode
  const wrap=document.querySelector('#panel-configuration > div')
  if(!wrap) return
  wrap.innerHTML='<div style="color:#A19F9D;font-size:12px;">Loading…</div>'
  await renderConfigContent(s,wrap)
}

async function hsiConfigToggleView(mode,sid,tabId,dbName){
  const s=sess(sid)
  if(!s) return
  s.configViewMode=mode
  await activateHsiTab(sid,tabId,dbName)
}

async function configPickRefFolder(){
  const s=activeSess()
  if(!s) return
  let dirHandle
  try{
    dirHandle=await window.showDirectoryPicker({mode:'read',id:'config-ref',...(_lastPickedHandle?{startIn:_lastPickedHandle}:{})})
  }catch(e){ if(e.name!=='AbortError') console.error(e); return }
  _lastPickedHandle=dirHandle
  s.configRefHandles={}
  for await(const [name,handle] of dirHandle.entries()){
    if(handle.kind==='file'&&name.endsWith('.ini')) s.configRefHandles[name]=handle
  }
  s._configRefLoaded=false
  s.configViewMode='pure'
  const wrap=document.querySelector('#panel-configuration > div')
  if(!wrap) return
  wrap.innerHTML='<div style="color:#A19F9D;font-size:12px;">Loading…</div>'
  await renderConfigContent(s,wrap)
}

async function hsiConfigPickRefFolder(sid,tabId,dbName){
  const s=sess(sid);if(!s||!s.hsiConfigData)return
  let dirHandle
  try{
    dirHandle=await window.showDirectoryPicker({mode:'read',id:'hsi-config-ref',...(_lastPickedHandle?{startIn:_lastPickedHandle}:{})})
  }catch(e){if(e.name!=='AbortError')console.error(e);return}
  _lastPickedHandle=dirHandle
  const refs={}
  try{for await(const[n,h]of dirHandle.entries()){if(h.kind==='file'&&n.endsWith('.ini'))refs[n]=h}}catch(e){}
  s.hsiConfigData.refHandles=refs
  s.hsiConfigData.parsedRef=null
  if(!s.configViewMode)s.configViewMode='pure'
  await activateHsiTab(sid,tabId,dbName)
}

async function configPickFolder(){
  const s=activeSess()
  if(!s) return
  let dirHandle
  try{
    dirHandle=await window.showDirectoryPicker({mode:'read',id:'config-folder',...(s.configDirHandle?{startIn:s.configDirHandle}:(_lastPickedHandle?{startIn:_lastPickedHandle}:{}))})
  }catch(e){ if(e.name!=='AbortError') console.error(e); return }
  _lastPickedHandle=dirHandle
  // Replace configDirHandle with the fresh user-picked handle and re-scan
  s.configDirHandle=dirHandle
  s.configFileHandles=[]
  s._configScanned=false
  const wrap=document.querySelector('#panel-configuration > div')
  if(!wrap) return
  wrap.innerHTML='<div style="color:#A19F9D;font-size:12px;">Loading…</div>'
  await scanConfigDir(s)
  s._configScanned=true
  if(!s.configFileHandles.length){
    wrap.innerHTML='<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>No <strong>.ini files</strong> found in the selected folder.</span></div>'
    return
  }
  if(!s.configViewMode) s.configViewMode='pure'
  await renderConfigContent(s,wrap)
}

async function hsiPermUpload(btn){
  let fh
  try{
    ;[fh]=await window.showOpenFilePicker({
      id:'hsi-ref-file',
      types:[{description:'Log file',accept:{'text/plain':['.log','.txt']}}],
      multiple:false,
      ...(_lastPickedHandle?{startIn:_lastPickedHandle}:{})
    })
    _lastPickedHandle=fh
  }catch(e){if(e.name!=='AbortError')alert('Error: '+e.message);return}
  try{
    const f=await fh.getFile()
    const text=await f.text()
    const container=btn.closest('.hsi-content-area')
    if(!container)return

    const refSections=parsePermSections(text)
    const refMap=new Map(refSections.map(s=>[s.path,s]))
    const refVer=_extractPermVersionLine(text)
    const badge=container.querySelector('.hsi-ref-version-badge')
    if(badge) badge.innerHTML=refVer?`<div style="font-size:10px;color:#605E5C;font-weight:400;margin-top:3px;font-family:Consolas,monospace;">${escHtml(refVer)}</div>`:''

    // Fill existing captured sections
    const refCols=container.querySelectorAll('.hsi-ref-section[data-ref-path]')
    const capturedPaths=new Set()
    refCols.forEach(col=>{
      const path=col.getAttribute('data-ref-path')
      capturedPaths.add(path)
      col.innerHTML=refMap.has(path)
        ?renderPermContentLines(refMap.get(path).lines)
        :'<div class="hsi-perm-ref-empty" style="color:#A19F9D;">Path not in reference file</div>'
    })

    // Add sections only in reference (not in captured)
    const TOP_BTN=`<a href="#hsi-top" style="font-size:0.76em;text-decoration:none;color:#6c757d;padding:2px 8px;border:1px solid #dee2e6;border-radius:12px;white-space:nowrap;flex-shrink:0;" title="Top">▲ TOP</a>`
    for(const sec of refSections){
      if(capturedPaths.has(sec.path))continue
      const wrap=document.createElement('div')
      wrap.innerHTML=`<div class="hsi-h4">${TOP_BTN} ls -lah ${escHtml(sec.path)} <span style="font-size:0.75em;background:#fff3cd;color:#856404;padding:1px 7px;border-radius:4px;margin-left:6px;">Reference only</span></div>
        <div class="hsi-perm-split">
          <div class="hsi-perm-col"><div class="hsi-log-block"><div class="hsi-perm-ref-empty" style="color:#A19F9D;">Not in captured data</div></div></div>
          <div class="hsi-perm-col"><div class="hsi-log-block">${renderPermContentLines(sec.lines)}</div></div>
        </div>`
      container.appendChild(wrap)
    }

    btn.textContent='📄 '+f.name
    btn.style.background='#198754'
  }catch(e){alert('Error loading file: '+e.message)}
}

function renderAvailability(text,hostName,filename){
  const lines=text.split('\n').map(l=>l.replace(/\r$/,'')).filter(l=>l.trim())
  if(lines.length<2)return '<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>File is empty or has no data.</span></div>'
  const headers=lines[0].split(';')
  const rows=lines.slice(1).map(l=>l.split(';'))
  const COL={}
  headers.forEach((h,i)=>COL[h.trim()]=i)
  const STATUS_COLS=new Set(['system_status','host_status'])
  const ACTIVE_COLS=new Set(['system_active','host_active','service_active','database_active','is_origin'])
  function statusTag(val){
    const v=(val||'').toLowerCase()
    if(v==='ok') return tag('tag-green',val)
    if(v==='warning') return tag('tag-warn',val)
    if(v==='error') return tag('tag-red',val)
    if(v==='unknown') return tag('tag-orange',val)
    if(v==='') return ''
    return `<span class="mono">${escHtml(val)}</span>`
  }
  function activeTag(val){
    const v=(val||'').toLowerCase()
    if(v==='true'||v==='1') return tag('tag-green',val)
    if(v==='false'||v==='0') return `<span class="mono" style="color:#A19F9D;">${escHtml(val)}</span>`
    if(v==='') return ''
    return `<span class="mono">${escHtml(val)}</span>`
  }
  function eventTag(val){
    const v=(val||'').toLowerCase()
    if(v==='ping') return `<span class="mono" style="color:#A19F9D;">${escHtml(val)}</span>`
    if(v.includes('start')) return tag('tag-green',val)
    if(v.includes('stop')) return tag('tag-orange',val)
    if(v.includes('error')||v.includes('fail')||v.includes('crash')) return tag('tag-red',val)
    if(v==='') return ''
    return tag('tag-blue',val)
  }
  const tbodyId='avail-body-'+hostName.replace(/[^a-z0-9]/gi,'-')
  const hideCount=rows.filter(r=>(r[COL['event_name']]||'').toLowerCase()==='ping'&&(r[COL['system_status']]||'').toLowerCase()==='ok'&&(r[COL['host_status']]||'').toLowerCase()==='ok').length
  let html=`<div class="card"><div class="card-title" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">🟢 System Availability <span style="font-weight:400;font-size:11px;color:#605E5C;">${escHtml(hostName)} &nbsp;|&nbsp; ${rows.length} rows &nbsp;|&nbsp; ${escHtml(filename)}</span>
  <button id="${tbodyId}-btn" onclick="toggleAvailOk('${tbodyId}')" style="margin-left:auto;padding:2px 10px;border:1px solid #EDEBE9;border-radius:2px;background:#F3F2F1;font-family:inherit;font-size:11px;cursor:pointer;">🙈 Hide ping/ok rows (${hideCount})</button>
  </div>
  <div style="overflow-x:auto;max-height:calc(100vh - 160px);overflow-y:auto;">
  <table class="data-table" style="white-space:nowrap;width:auto;min-width:100%;">
  <thead style="position:sticky;top:0;z-index:5;"><tr>`
  for(const h of headers) html+=`<th>${escHtml(h)}</th>`
  html+=`</tr></thead><tbody id="${tbodyId}">`
  let _rowJ = 0
  for(const row of rows){
    const evtName=(row[COL['event_name']]||'').toLowerCase()
    const sysStatus=(row[COL['system_status']]||'').toLowerCase()
    const hostStatus=(row[COL['host_status']]||'').toLowerCase()
    const isPing=evtName==='ping'
    const isHideable=isPing&&sysStatus==='ok'&&hostStatus==='ok'
    html+=`<tr data-orig-line="${escHtml(lines[_rowJ+1]||'')}"${isHideable?' data-hideable="1"':''}${isPing?' style="opacity:0.45;"':''}>`
    _rowJ++
    for(let i=0;i<headers.length;i++){
      const colName=headers[i].trim()
      const val=row[i]??''
      let cell
      if(STATUS_COLS.has(colName)) cell=statusTag(val)
      else if(ACTIVE_COLS.has(colName)) cell=activeTag(val)
      else if(colName==='event_name') cell=eventTag(val)
      else if(colName==='error_message'&&val) cell=`<span class="mono" style="color:#CF1322;">${escHtml(val)}</span>`
      else cell=val?`<span class="mono">${escHtml(val)}</span>`:''
      html+=`<td>${cell}</td>`
    }
    html+=`</tr>`
  }
  html+=`</tbody></table></div></div>`
  return html
}

function toggleAvailOk(tbodyId){
  const tbody=document.getElementById(tbodyId)
  const btn=document.getElementById(tbodyId+'-btn')
  if(!tbody||!btn) return
  const hiding=btn.dataset.hiding!=='1'
  btn.dataset.hiding=hiding?'1':''
  const hideCount=tbody.querySelectorAll('tr[data-hideable="1"]').length
  btn.textContent=hiding?`👁 Show ping/ok rows (${hideCount})`:`🙈 Hide ping/ok rows (${hideCount})`
  tbody.querySelectorAll('tr[data-hideable="1"]').forEach(tr=>{tr.style.display=hiding?'none':''})
}


// ══════════════════════════════════════════════════════════════════════════
// Nameserver History — Chart.js viewer
// ══════════════════════════════════════════════════════════════════════════

// Fixed per-KPI colors — 1:1 with original ngx-hana-nameserver-history-viewer UIService.getColors()
const _NSC_COLORS={
  cpuUsed:[199,21,133],memoryResident:[238,130,238],memoryTotalResident:[72,61,139],memoryUsed:[0,0,205],memoryLimit:[255,105,180],memorySize:[70,130,180],diskUsed:[25,25,112],diskSize:[0,255,255],networkIn:[102,51,153],networkOut:[245,222,179],swapIn:[47,79,79],swapOut:[205,92,92],
  indexserverCpu:[255,99,71],indexserverCpuSys:[255,20,147],indexserverMemUsed:[0,255,0],indexserverMemLimit:[139,0,0],indexserverHandles:[139,0,139],indexserverPingtime:[189,183,107],indexserverSwapIn:[112,128,144],
  sqlConnections:[85,107,47],internalConnections:[46,139,87],externalConnections:[147,112,219],idleConnections:[216,191,216],sqlTransactions:[220,20,60],internalTransactions:[186,85,211],externalTransactions:[221,160,221],userTransactions:[210,105,30],sqlBlockedTrans:[0,0,255],sqlStatements:[188,143,143],cidRange:[32,178,170],tidRange:[124,252,0],pendingRequestCount:[160,32,240],
  mvccNum:[65,105,225],acquiredRecordLocks:[0,250,154],
  searchCount:[127,255,212],indexingCount:[0,191,255],mergeCount:[135,206,235],unloadCount:[255,165,0],
  indexserverThreads:[0,100,0],waitingThreads:[176,48,96],totalThreads:[100,149,237],activeSqlExecutors:[175,238,238],waitingSqlExecutors:[50,205,50],totalSqlExecutors:[240,230,140],
  dataWriteSize:[102,205,170],dataWriteTime:[169,169,169],logWriteSize:[160,82,45],logWriteTime:[128,128,0],dataReadSize:[255,215,0],dataReadTime:[95,158,160],logReadSize:[255,0,0],logReadTime:[184,134,11],
  dataBackupWriteSize:[255,255,0],dataBackupWriteTime:[154,205,50],logBackupWriteSize:[0,0,139],logBackupWriteTime:[219,112,147],
  mutexCollisionCount:[244,164,96],readWriteLockCollisionCount:[233,150,122],
  admissinControlAdmitCount:[143,188,143],admissionControlRejectCount:[255,0,255],admissionControlWaitingRequests:[153,50,204],admissionControlWaitTime:[144,238,144],
  admissionControlEnqueueCount:[218,165,32],admissionControlDequeueCount:[72,209,204],admissionControlTimeoutCount:[199,21,133],
}
function _nscColor(name,mi,alpha){
  const c=_NSC_COLORS[name]
  if(c)return`rgba(${c[0]},${c[1]},${c[2]},${alpha==null?0.8:alpha})`
  // deterministic fallback for any metric without a fixed color
  let h=0;for(let i=0;i<name.length;i++)h=(h*31+name.charCodeAt(i))&0xffffff
  const r=(h&0xff),g=((h>>8)&0xff),b=((h>>16)&0xff)
  return`rgba(${r},${g},${b},${alpha==null?0.8:alpha})`
}
function _nscCommas(num){
  const[ip,dp]=String(num).split('.');const iw=ip.replace(/\B(?=(\d{3})+(?!\d))/g,',');return dp?`${iw}.${dp}`:iw
}
const _NSC_DEFAULT=new Set(['cpuUsed','indexserverMemUsed','mvccNum'])
const _nsChartState={}

// Hardcoded metric → display group (10 groups matching reference tool)
const _NSC_GROUPS={
  'cpuUsed':'Host','memoryResident':'Host','memoryTotalResident':'Host','memoryUsed':'Host','memoryLimit':'Host','memorySize':'Host','diskUsed':'Host','diskSize':'Host','networkIn':'Host','networkOut':'Host','swapIn':'Host','swapOut':'Host',
  'indexserverCpu':'Index Server','indexserverCpuSys':'Index Server','indexserverMemUsed':'Index Server','indexserverMemLimit':'Index Server','indexserverHandles':'Index Server','indexserverPingtime':'Index Server','indexserverSwapIn':'Index Server',
  'sqlConnections':'SQL','internalConnections':'SQL','externalConnections':'SQL','idleConnections':'SQL','sqlTransactions':'SQL','internalTransactions':'SQL','externalTransactions':'SQL','userTransactions':'SQL','sqlBlockedTrans':'SQL','sqlStatements':'SQL','cidRange':'SQL','tidRange':'SQL','pendingRequestCount':'SQL',
  'mvccNum':'Row Store','acquiredRecordLocks':'Row Store',
  'searchCount':'Column Store','indexingCount':'Column Store','mergeCount':'Column Store','unloadCount':'Column Store',
  'indexserverThreads':'Threads','waitingThreads':'Threads','totalThreads':'Threads','activeSqlExecutors':'Threads','waitingSqlExecutors':'Threads','totalSqlExecutors':'Threads',
  'dataWriteSize':'Persistence','dataWriteTime':'Persistence','logWriteSize':'Persistence','logWriteTime':'Persistence','dataReadSize':'Persistence','dataReadTime':'Persistence','logReadSize':'Persistence','logReadTime':'Persistence',
  'dataBackupWriteSize':'Backup','dataBackupWriteTime':'Backup','logBackupWriteSize':'Backup','logBackupWriteTime':'Backup',
  'mutexCollisionCount':'Synchronization Primitives','readWriteLockCollisionCount':'Synchronization Primitives',
  'admissinControlAdmitCount':'Session Admission Control','admissionControlRejectCount':'Session Admission Control','admissionControlWaitingRequests':'Session Admission Control','admissionControlWaitTime':'Session Admission Control','admissionControlEnqueueCount':'Session Admission Control','admissionControlDequeueCount':'Session Admission Control','admissionControlTimeoutCount':'Session Admission Control',
}
// Metric → scale group (same-group metrics share Y-Scale; 'unknown' = individual)
const _NSC_SGROUPS={
  'cpuUsed':'pct','indexserverCpu':'pct','indexserverCpuSys':'pct',
  'memoryResident':'memory','memoryTotalResident':'memory','memoryUsed':'memory','memoryLimit':'memory','memorySize':'memory','indexserverMemUsed':'memory','indexserverMemLimit':'memory',
  'diskUsed':'disk','diskSize':'disk',
  'networkIn':'net','networkOut':'net',
  'swapIn':'swap','swapOut':'swap','indexserverSwapIn':'swap',
  'searchCount':'req','indexingCount':'req','mergeCount':'req','unloadCount':'req',
  'sqlStatements':'stmt',
  'dataWriteSize':'wrsize','logWriteSize':'wrsize','dataReadSize':'wrsize','logReadSize':'wrsize','dataBackupWriteSize':'wrsize','logBackupWriteSize':'wrsize',
  'dataWriteTime':'wrtime','logWriteTime':'wrtime','dataReadTime':'wrtime','logReadTime':'wrtime','dataBackupWriteTime':'wrtime','logBackupWriteTime':'wrtime',
  'sqlConnections':'conn','internalConnections':'conn','externalConnections':'conn','idleConnections':'conn',
  'sqlTransactions':'trans','internalTransactions':'trans','externalTransactions':'trans','userTransactions':'trans',
}
// Metric → unit conversion type
const _NSC_CONV={
  'memoryResident':'mb','memoryTotalResident':'mb','memoryUsed':'mb','memoryLimit':'mb','memorySize':'mb','indexserverMemUsed':'mb','indexserverMemLimit':'mb',
  'diskUsed':'gb','diskSize':'gb',
  'networkIn':'mb_rate','networkOut':'mb_rate','swapIn':'mb_rate','swapOut':'mb_rate','indexserverSwapIn':'mb_rate',
  'dataWriteSize':'mb_rate','logWriteSize':'mb_rate','dataReadSize':'mb_rate','logReadSize':'mb_rate','dataBackupWriteSize':'mb_rate','logBackupWriteSize':'mb_rate',
  'dataWriteTime':'us_rate','logWriteTime':'us_rate','dataReadTime':'us_rate','logReadTime':'us_rate','dataBackupWriteTime':'us_rate','logBackupWriteTime':'us_rate',
  'searchCount':'rate','indexingCount':'rate','mergeCount':'rate','unloadCount':'rate',
  'sqlStatements':'rate',
  'mutexCollisionCount':'rate','readWriteLockCollisionCount':'rate',
  'admissinControlAdmitCount':'rate','admissionControlRejectCount':'rate','admissionControlWaitingRequests':'rate','admissionControlWaitTime':'rate','admissionControlEnqueueCount':'rate','admissionControlDequeueCount':'rate','admissionControlTimeoutCount':'rate',
}
// Human-readable display labels — 1:1 with original ngx-hana-nameserver-history-viewer KPI names
const _NSC_LABELS={
  'cpuUsed':'CPU','memoryResident':'Database Resident Memory','memoryTotalResident':'Total Resident Memory',
  'memoryUsed':'Database Used Memory','memoryLimit':'Database Allocation Limit','memorySize':'Physical Memory Size',
  'diskUsed':'Disk Used','diskSize':'Disk Size','networkIn':'Network In','networkOut':'Network Out','swapIn':'Swap In','swapOut':'Swap Out',
  'indexserverCpu':'Index Server CPU','indexserverCpuSys':'System CPU',
  'indexserverMemUsed':'Memory Used','indexserverMemLimit':'Memory Allocation Limit',
  'indexserverHandles':'Handles','indexserverPingtime':'Ping Time','indexserverSwapIn':'Index Server Swap In',
  'sqlConnections':'Open Connections','internalConnections':'Internal Connections','externalConnections':'External Connections',
  'idleConnections':'Idle Connections','sqlTransactions':'Open Transactions','internalTransactions':'Internal Transactions',
  'externalTransactions':'External Transactions','userTransactions':'User Transactions',
  'sqlBlockedTrans':'Blocked Transactions','sqlStatements':'Statements',
  'cidRange':'Active Commit ID Range','tidRange':'Active Transaction ID Range','pendingRequestCount':'Pending Request Count',
  'mvccNum':'Active Versions','acquiredRecordLocks':'Acquired Record Locks',
  'searchCount':'Read Requests','indexingCount':'Write Requests','mergeCount':'Merge Requests','unloadCount':'Column Unloads',
  'indexserverThreads':'Active Threads','waitingThreads':'Waiting Threads','totalThreads':'Total Threads',
  'activeSqlExecutors':'Active SqlExecutors','waitingSqlExecutors':'Waiting SqlExecutors','totalSqlExecutors':'Total SqlExecutors',
  'dataWriteSize':'Data Write Size','dataWriteTime':'Data Write Time','logWriteSize':'Log Write Size','logWriteTime':'Log Write Time',
  'dataReadSize':'Data Read Size','dataReadTime':'Data Read Time','logReadSize':'Log Read Size','logReadTime':'Log Read Time',
  'dataBackupWriteSize':'Data Backup Write Size','dataBackupWriteTime':'Data Backup Write Time',
  'logBackupWriteSize':'Log Backup Write Size','logBackupWriteTime':'Log Backup Write Time',
  'mutexCollisionCount':'Mutex Collisions','readWriteLockCollisionCount':'Read/Write Lock Collisions',
  'admissinControlAdmitCount':'Admitted Requests','admissionControlRejectCount':'Rejected Requests',
  'admissionControlWaitingRequests':'Waiting Requests','admissionControlWaitTime':'Wait Time',
  'admissionControlEnqueueCount':'Enqueued Requests','admissionControlDequeueCount':'Dequeued Requests',
  'admissionControlTimeoutCount':'Timed out Requests',
}
// Metric → display unit (1:1 with original Unit enum). Empty string = no unit.
const _NSC_UNITS={
  cpuUsed:'%',indexserverCpu:'%',indexserverCpuSys:'%',
  memoryResident:'MB',memoryTotalResident:'MB',memoryUsed:'MB',memoryLimit:'MB',memorySize:'MB',indexserverMemUsed:'MB',indexserverMemLimit:'MB',
  diskUsed:'GB',diskSize:'GB',
  networkIn:'MB/s',networkOut:'MB/s',swapIn:'MB/s',swapOut:'MB/s',indexserverSwapIn:'MB/s',
  dataWriteSize:'MB/s',logWriteSize:'MB/s',dataReadSize:'MB/s',logReadSize:'MB/s',dataBackupWriteSize:'MB/s',logBackupWriteSize:'MB/s',
  dataWriteTime:'Sec/s',logWriteTime:'Sec/s',dataReadTime:'Sec/s',logReadTime:'Sec/s',dataBackupWriteTime:'Sec/s',logBackupWriteTime:'Sec/s',admissionControlWaitTime:'Sec/s',
  indexserverPingtime:'ms',
  sqlStatements:'stm/s',
  searchCount:'req/s',indexingCount:'req/s',mergeCount:'req/s',unloadCount:'req/s',admissinControlAdmitCount:'req/s',admissionControlRejectCount:'req/s',admissionControlWaitingRequests:'req/s',admissionControlEnqueueCount:'req/s',admissionControlDequeueCount:'req/s',admissionControlTimeoutCount:'req/s',
  mutexCollisionCount:'col/s',readWriteLockCollisionCount:'col/s',
  indexserverHandles:'',sqlConnections:'',internalConnections:'',externalConnections:'',idleConnections:'',sqlTransactions:'',internalTransactions:'',externalTransactions:'',userTransactions:'',sqlBlockedTrans:'',cidRange:'',tidRange:'',pendingRequestCount:'',mvccNum:'',acquiredRecordLocks:'',indexserverThreads:'',waitingThreads:'',totalThreads:'',activeSqlExecutors:'',waitingSqlExecutors:'',totalSqlExecutors:'',
}
// Apply unit labels + numeric conversions to parsed data (in-place):
//   mb = bytes→MB (÷1048576), gb = bytes→GB (÷1073741824)
//   rate = count÷interval_s, mb_rate = bytes÷1048576÷interval_s, us_rate = µs÷1e6÷interval_s
function _nscApplyConversions(parsed){
  parsed.metrics.forEach((m,mi)=>{
    if(_NSC_UNITS[m.name]!=null)m.unit=_NSC_UNITS[m.name]
    if(_NSC_LABELS[m.name])m.label=_NSC_LABELS[m.name]
    const ct=_NSC_CONV[m.name];if(!ct)return
    for(const port of parsed.ports){
      const pd=parsed.byPort[port],vals=pd.values[mi],ts=pd.timestamps
      if(ct==='mb'){
        for(let i=0;i<vals.length;i++)if(Number.isFinite(vals[i]))vals[i]/=1048576
      }else if(ct==='gb'){
        for(let i=0;i<vals.length;i++)if(Number.isFinite(vals[i]))vals[i]/=1073741824
      }else if(ct==='rate'){
        vals[0]=0
        for(let i=1;i<vals.length;i++){const dt=(ts[i]-ts[i-1])/1000;vals[i]=(dt>0&&Number.isFinite(vals[i]))?Math.max(0,vals[i]/dt):NaN}
      }else if(ct==='mb_rate'){
        vals[0]=0
        for(let i=1;i<vals.length;i++){const dt=(ts[i]-ts[i-1])/1000;vals[i]=(dt>0&&Number.isFinite(vals[i]))?Math.max(0,vals[i]/1048576/dt):NaN}
      }else if(ct==='us_rate'){
        vals[0]=0
        for(let i=1;i<vals.length;i++){const dt=(ts[i]-ts[i-1])/1000;vals[i]=(dt>0&&Number.isFinite(vals[i]))?Math.max(0,vals[i]/1e6/dt):NaN}
      }
    }
  })
}

function _nscAxisId(unit){
  if(!unit)return 'y-rate'
  if(unit.includes('%'))return 'y-pct'
  if(unit.toLowerCase().includes('byte'))return 'y-bytes'
  return 'y-rate'
}
function _nscFmtBytes(v){const a=Math.abs(v);if(a>=1e9)return(v/1e9).toFixed(1)+'G';if(a>=1e6)return(v/1e6).toFixed(1)+'M';if(a>=1e3)return(v/1e3).toFixed(1)+'K';return v.toFixed(0)}
function _nscFmtTs(ms){const d=new Date(ms),p=n=>String(n).padStart(2,'0');return`${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`}

function _nscLttb(ts,ys,n){
  const pts=ts.map((x,i)=>({x,y:ys[i]})).filter(p=>Number.isFinite(p.y))
  if(!pts.length)return{xs:[],ys:[]}
  const len=pts.length
  if(len<=n)return{xs:pts.map(p=>p.x),ys:pts.map(p=>p.y)}
  const outX=[pts[0].x],outY=[pts[0].y]
  const bSz=(len-2)/(n-2);let a=0
  for(let i=0;i<n-2;i++){
    const aS=Math.floor((i+1)*bSz)+1,aE=Math.min(Math.floor((i+2)*bSz)+1,len)
    let avgX=0,avgY=0;for(let j=aS;j<aE;j++){avgX+=pts[j].x;avgY+=pts[j].y}
    avgX/=(aE-aS);avgY/=(aE-aS)
    const bS=Math.floor(i*bSz)+1,bE=Math.min(Math.floor((i+1)*bSz)+1,len)
    let maxA=-1,maxI=bS
    for(let j=bS;j<bE;j++){const area=Math.abs((pts[a].x-avgX)*(pts[j].y-pts[a].y)-(pts[a].x-pts[j].x)*(avgY-pts[a].y))*0.5;if(area>maxA){maxA=area;maxI=j}}
    outX.push(pts[maxI].x);outY.push(pts[maxI].y);a=maxI
  }
  outX.push(pts[len-1].x);outY.push(pts[len-1].y)
  return{xs:outX,ys:outY}
}

function _nscCat(name){
  const n=name.toLowerCase()
  if(n.includes('cpu')||n.includes('sys'))return'cpu'
  if(n.includes('mem')||n.includes('heap')||n.includes('swap'))return'mem'
  if(n.includes('sql')||n.includes('statement')||n.includes('transaction')||n.includes('connection'))return'sql'
  if(n.includes('thread'))return'thread'
  return'other'
}

function nsChartParse(txt){
  const rawLines=txt.split('\n')
  let hi=0;while(hi<rawLines.length&&!rawLines[hi].trim())hi++
  if(hi>=rawLines.length)return null
  const rawH=rawLines[hi].split(';').map(h=>h.trim())
  const clean=rawH.map(h=>h.replace(/\s*\[.*?\]$/,'').trim())
  const units=rawH.map(h=>{const m=h.match(/\[([^\]]+)\]$/);return m?m[1]:''})
  const iHost=clean.indexOf('host'),iPort=clean.indexOf('port'),iTime=clean.indexOf('time')
  if(iHost<0||iTime<0)return null
  const mCols=clean.map((_,i)=>i).filter(i=>i!==iHost&&i!==iPort&&i!==iTime)
  const metrics=mCols.map(i=>({idx:i,name:clean[i],unit:units[i],label:rawH[i]}))
  const prev=new Float64Array(rawH.length)
  const byPort={}
  for(let ri=hi+1;ri<rawLines.length;ri++){
    const line=rawLines[ri];if(!line||!line.trim())continue
    const parts=line.split(';')
    const rawHost=(parts[iHost]||'').trim()
    const rawPort=iPort>=0?(parts[iPort]||'').trim():''
    const isHostRow=rawHost&&!/^[\d><]/.test(rawHost)
    const isServiceRow=!isHostRow&&rawPort&&/^[\d><]/.test(rawPort)
    for(let ci=0;ci<parts.length&&ci<prev.length;ci++){
      const v=(parts[ci]||'').trim();if(!v)continue
      if(v[0]==='>'){prev[ci]+=parseFloat(v.slice(1))||0}
      else if(v[0]==='<'){prev[ci]-=parseFloat(v.slice(1))||0}
      else{const n=parseFloat(v);if(!isNaN(n))prev[ci]=n}
    }
    if(isServiceRow){
      const portStr=String(Math.round(prev[iPort]))
      if(!byPort[portStr])byPort[portStr]={timestamps:[],values:mCols.map(()=>[])}
      byPort[portStr].timestamps.push(prev[iTime]*1000)
      mCols.forEach((ci,mi)=>byPort[portStr].values[mi].push(prev[ci]))
    }
  }
  return{metrics,ports:Object.keys(byPort).sort(),byPort}
}

async function nsChartPanel(panel,s){
  if(!s?.nsHistoryHandles?.length){
    panel.innerHTML='<div class="not-found-msg" style="margin:16px;"><span class="nf-icon">⚠️</span><span>No <strong>nameserver_history.trc</strong> found at <code>HDB&lt;inst&gt;/&lt;host&gt;/trace/</code>.</span></div>'
    return
  }
  if(typeof Chart==='undefined'){
    panel.innerHTML='<div class="not-found-msg" style="margin:16px;"><span class="nf-icon">⚠️</span><span><strong>chartjs.min.js</strong> not found — Chart.js 4 UMD build must be in the app folder.</span></div>'
    return
  }
  panel.style.display='flex';panel.style.flexDirection='column';panel.style.overflow='hidden';panel.style.height='100%'
  panel.innerHTML=''
  const tabBar=document.createElement('div')
  tabBar.style.cssText='display:flex;border-bottom:1px solid #EDEBE9;background:#F3F2F1;padding:0 12px;overflow-x:auto;white-space:nowrap;position:sticky;top:0;z-index:10;flex-shrink:0;'
  panel.appendChild(tabBar)
  const contentDiv=document.createElement('div')
  contentDiv.style.cssText='flex:1;min-height:0;overflow:hidden;display:flex;flex-direction:column;'
  panel.appendChild(contentDiv)
  let activeHost=null,_loadGen=0
  function _switchTab(hn){
    tabBar.querySelectorAll('button').forEach(b=>{
      const a=b.dataset.host===hn
      b.style.color=a?'#0078D4':'#605E5C';b.style.borderBottom=a?'2px solid #0078D4':'2px solid transparent'
      b.style.fontWeight=a?'600':'normal';b.style.background=a?'#EFF6FC':'transparent'
    })
  }
  for(const{hostName,handle}of s.nsHistoryHandles){
    const btn=document.createElement('button')
    btn.dataset.host=hostName
    btn.style.cssText='display:inline-flex;align-items:center;gap:5px;height:36px;padding:0 14px;border:none;border-bottom:2px solid transparent;background:transparent;font-family:inherit;font-size:12px;color:#605E5C;cursor:pointer;white-space:nowrap;'
    btn.innerHTML=`🖥️ ${escHtml(hostName)}`
    btn.onclick=async()=>{
      if(activeHost===hostName)return
      activeHost=hostName;_switchTab(hostName)
      const gen=++_loadGen
      await nsChartLoadHost(contentDiv,hostName,handle,()=>gen!==_loadGen)
    }
    tabBar.appendChild(btn)
  }
  tabBar.querySelector('button')?.click()
}

async function nsChartLoadHost(container,hostName,handle,isCancelled){
  container.innerHTML='<div style="color:#A19F9D;font-size:12px;padding:16px;">Parsing nameserver_history.trc…</div>'
  try{
    const file=await handle.getFile()
    const txt=await file.text()
    if(isCancelled?.())return
    const parsed=nsChartParse(txt)
    if(isCancelled?.())return
    if(!parsed||!parsed.ports.length){
      container.innerHTML='<div class="not-found-msg" style="margin:16px;"><span class="nf-icon">⚠️</span><span>No data found in nameserver_history.trc.</span></div>'
      return
    }
    const cid='nsc-'+hostName.replace(/[^a-z0-9]/gi,'-')
    if(_nsChartState[cid]?.chart){_nsChartState[cid].chart.destroy();delete _nsChartState[cid].chart}
    _nscApplyConversions(parsed)
    // Prefer indexserver port; skip nameserver/preprocessor/stats/xsengine (last 2 digits in skip list)
    const _SKIP_SFXS=new Set(['01','02','04','05','06','07','10','11','12','29'])
    const preferredPort=parsed.ports.find(p=>!_SKIP_SFXS.has(p.slice(-2)))||parsed.ports[0]
    const defVis=new Set(parsed.metrics.filter(m=>_NSC_DEFAULT.has(m.name)).map(m=>m.name))
    if(!defVis.size)parsed.metrics.slice(0,5).forEach(m=>defVis.add(m.name))
    // Y-Scale: shared per known scale group; individual for unknown
    const sgMaxes={},indMaxes=new Array(parsed.metrics.length).fill(0)
    parsed.metrics.forEach((m,mi)=>{
      const sg=_NSC_SGROUPS[m.name]||'unknown'
      if(sg!=='unknown'&&sgMaxes[sg]==null)sgMaxes[sg]=0
      for(const p of parsed.ports){
        const vals=parsed.byPort[p].values[mi]
        for(const v of vals){
          if(!Number.isFinite(v))continue
          if(sg==='unknown'){if(v>indMaxes[mi])indMaxes[mi]=v}
          else{if(v>sgMaxes[sg])sgMaxes[sg]=v}
        }
      }
    })
    const yScaleArray=parsed.metrics.map((m,mi)=>{
      const sg=_NSC_SGROUPS[m.name]||'unknown'
      if(sg==='pct')return 100
      const base=_nscCalcYScale(sg==='unknown'?indMaxes[mi]:sgMaxes[sg]||0)
      if(sg==='swap')return Math.max(100,base)  // original: swap group min Y-Scale 100
      return base
    })
    if(isCancelled?.())return
    _nsChartState[cid]={parsedData:parsed,hostName,visiblePort:preferredPort,visibleMetrics:defVis,fromMs:null,toMs:null,yScaleArray}
    nsChartBuildUI(container,cid)
    nsChartDraw(cid)
  }catch(e){
    container.innerHTML=`<div class="not-found-msg" style="margin:16px;"><span class="nf-icon">⚠️</span><span>Error: ${escHtml(String(e))}</span></div>`
  }
}

function _nscScaleGroup(name,unit){
  const n=name.toLowerCase(),u=(unit||'').toLowerCase()
  if(u.includes('%'))return'pct'
  if(n.includes('disk'))return'disk'
  if(n.includes('network'))return'net'
  if(n.includes('swap'))return'swap'
  if(u.includes('byte'))return'memory'
  if(n.includes('connection')||n.includes('session'))return'conn'
  if(n.includes('statement')||n.includes('sql')||n.includes('execution'))return'stmt'
  if(n.includes('transaction'))return'trans'
  if(n.includes('thread'))return'thread'
  return'other'
}

function _nscCalcYScale(value){
  // 1:1 with original calculateYScale: round up to next 2,5,10,20,50,100,...
  if(!Number.isFinite(value)||value<=0)return 100
  const scale=Math.pow(10,Math.floor(Math.log10(value)))
  if(scale>=value)return scale
  if(2*scale>=value)return 2*scale
  if(5*scale>=value)return 5*scale
  return 10*scale
}

function _nscFmtYScale(v){if(!Number.isFinite(v))return'—';if(v>=1e9)return(v/1e9).toFixed(0)+'B';if(v>=1e6)return(v/1e6).toFixed(0)+'M';if(v>=1000)return(v/1000).toFixed(0)+'K';return String(Math.round(v))}
function _nscSid(s){return s.replace(/[^a-zA-Z0-9]/g,'_')}


function _nscMsToDatetimeLocal(ms){const d=new Date(ms),p=n=>String(n).padStart(2,'0');return`${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`}
function _nscAxisLabel(unit){if(!unit)return 'Auto';if(unit.includes('%'))return '0–100%';if(unit.toLowerCase().includes('byte'))return 'Auto';return 'Auto'}
function _nscFmtStat(v,unit){if(!Number.isFinite(v))return '—';if(unit?.toLowerCase().includes('byte'))return _nscFmtBytes(v);if(Math.abs(v)>=1e6)return(v/1e6).toFixed(1)+'M';if(Math.abs(v)>=1000)return Math.round(v).toLocaleString();return v%1===0?String(v):v.toFixed(2)}

function nsChartToggleRefs(btn,cid){
  const pid=cid+'-refs-pop'
  let pop=document.getElementById(pid)
  if(pop){pop.remove();return}
  pop=document.createElement('div')
  pop.id=pid
  pop.style.cssText='position:absolute;background:#fff;border:1px solid #EDEBE9;border-radius:2px;box-shadow:0 4px 12px rgba(0,0,0,.15);z-index:9999;padding:12px 16px;font-size:12px;min-width:340px;'
  pop.innerHTML=`<div style="font-weight:600;margin-bottom:8px;color:#323130;">References</div>
<div style="display:flex;flex-direction:column;gap:7px;">
<a href="https://me.sap.com/notes/3367214" target="_blank" style="color:#0078D4;text-decoration:none;display:flex;align-items:center;gap:6px;">📋 KBA 3367214 — HANA Nameserver History</a>
<a href="https://github.com/ckyycc/ngx-hana-nameserver-history-viewer" target="_blank" style="color:#0078D4;text-decoration:none;display:flex;align-items:center;gap:6px;">🐙 GitHub — ngx-hana-nameserver-history-viewer</a>
<a href="https://ckyycc.github.io/ngx-hana-nameserver-history-viewer/" target="_blank" style="color:#0078D4;text-decoration:none;display:flex;align-items:center;gap:6px;">🌐 Live Demo (GitHub Pages)</a>
<a href="http://nshviewer.cfapps.sap.hana.ondemand.com" target="_blank" style="color:#0078D4;text-decoration:none;display:flex;align-items:center;gap:6px;">🌐 Live Demo (SAP Cloud)</a>
</div>`
  const toolbar=btn.closest('.nsc-toolbar')||btn.parentNode
  toolbar.style.position='relative'
  toolbar.appendChild(pop)
  // position directly under the References button
  pop.style.top=(btn.offsetTop+btn.offsetHeight+4)+'px'
  pop.style.left=btn.offsetLeft+'px'
  // keep inside the toolbar's right edge
  const overflow=(pop.offsetLeft+pop.offsetWidth)-toolbar.clientWidth
  if(overflow>0)pop.style.left=Math.max(0,btn.offsetLeft-overflow)+'px'
  function closeOnOutside(e){if(!pop.contains(e.target)&&e.target!==btn){pop.remove();document.removeEventListener('click',closeOnOutside,true)}}
  setTimeout(()=>document.addEventListener('click',closeOnOutside,true),0)
}

function nsChartBuildUI(container,cid){
  const st=_nsChartState[cid]
  const{parsedData:{metrics,ports},hostName,visiblePort,visibleMetrics}=st

  const portSvcMap={}
  if(topoData){const h=topoData.hosts.find(h=>h.name===hostName);if(h)h.services.forEach(s=>portSvcMap[String(s.port)]=s.name)}
  const portLbl=p=>{const s=portSvcMap[p];return s?`${p} — ${s}`:p}

  // Use hardcoded group map (reference tool order); unknown metrics fall into 'Other'
  const GROUP_ORDER=['Host','Index Server','SQL','Row Store','Column Store','Threads','Persistence','Backup','Synchronization Primitives','Session Admission Control','Other']
  const groupMap={}
  metrics.forEach(m=>{const g=_NSC_GROUPS[m.name]||'Other';if(!groupMap[g])groupMap[g]=[];groupMap[g].push(m)})
  const groups=GROUP_ORDER.filter(g=>groupMap[g]?.length).map(g=>({id:g.toLowerCase().replace(/[^a-z0-9]/g,'-'),label:g,metrics:groupMap[g]}))

  const portData=st.parsedData.byPort[visiblePort]
  const dtFrom=portData?.timestamps.length?_nscMsToDatetimeLocal(portData.timestamps[0]):''
  const dtTo=portData?.timestamps.length?_nscMsToDatetimeLocal(portData.timestamps[portData.timestamps.length-1]):''
  const tzLabel=Intl.DateTimeFormat().resolvedOptions().timeZone
  const rangeInfo=portData?.timestamps.length?`${_nscFmtTs(portData.timestamps[0])} ~ ${_nscFmtTs(portData.timestamps[portData.timestamps.length-1])}`:'N/A ~ N/A'

  const portSel=ports.length>1
    ?`<select id="${cid}-portsel" class="nsc-select" onchange="nsChartSwitchPortSel('${cid}')">${ports.map(p=>`<option value="${escHtml(p)}"${p===visiblePort?' selected':''}>${escHtml(portLbl(p))}</option>`).join('')}</select>`
    :`<span class="nsc-port-tag">${escHtml(portLbl(visiblePort))}</span>`

  let html=`<div class="nsc-toolbar">
    <label>Date Time Range From:</label>
    <input type="datetime-local" id="${cid}-from" class="nsc-dt-input" value="${dtFrom}">
    <label>To:</label>
    <input type="datetime-local" id="${cid}-to" class="nsc-dt-input" value="${dtTo}">
    <span class="nsc-tz">${escHtml(tzLabel)}</span>
    ${portSel}
    <button class="nsc-btn-primary" onclick="nsChartShow('${cid}')">Show</button>
    <button class="nsc-btn" onclick="nsChartReset('${cid}')">Reset Chart</button>
    <button class="nsc-btn" onclick="nsChartToggleRefs(this,'${cid}')">References <span style="font-size:9px;">▼</span></button>
    <span id="${cid}-info" class="nsc-tz"></span>
  </div>
  <div class="nsc-range-info" id="${cid}-range-info">${escHtml(hostName)} - ${escHtml(visiblePort)} ( ${escHtml(rangeInfo)} )</div>
  <div class="nsc-body">
    <div class="nsc-chart-area"><canvas id="${cid}-canvas"></canvas></div>
    <div class="nsc-param-panel">
      <input type="search" id="${cid}-search" class="nsc-search" placeholder="🔍 Enter Search Terms Here" oninput="nsChartFilter('${cid}',this.value)">
      <div class="nsc-param-header">
        <span>KPI</span><span style="text-align:center;">Y-Scale</span><span style="text-align:center;">Unit</span>
        <span style="text-align:right;">Max</span><span style="text-align:right;">Average</span>
      </div>
      <div class="nsc-param-rows" id="${cid}-param-rows">`

  groups.forEach(g=>{
    html+=`<div class="nsc-param-group" id="${cid}-grp-${g.id}"><div class="nsc-group-hdr" onclick="nsChartToggleGroup(this)">▼ ${escHtml(g.label)}</div>`
    g.metrics.forEach(m=>{
      const mi=metrics.indexOf(m)
      const color=_nscColor(m.name,mi,1)
      const chk=visibleMetrics.has(m.name)
      html+=`<div class="nsc-param-row${chk?' checked':''}" data-metric="${escHtml(m.name)}" data-label="${escHtml(m.label)}" id="${cid}-row-${_nscSid(m.name)}" style="border-left-color:${chk?color:'transparent'};">
        <span class="nsc-param-kpi">
          <input type="checkbox"${chk?' checked':''} data-metric="${escHtml(m.name)}" data-color="${color}" onchange="nsChartToggleMetric('${cid}',this.dataset.metric,this.checked)" style="cursor:pointer;margin:0;flex-shrink:0;">
          <span title="${escHtml(m.label)}" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(_NSC_LABELS[m.name]||m.name)}</span>
        </span>
        <span class="nsc-param-scale" style="text-align:center;cursor:default;" title="Y-axis scale (max)">${escHtml(Number.isFinite(st.yScaleArray?.[mi])?_nscCommas(st.yScaleArray[mi]):'')}</span>
        <span class="nsc-param-unit">${escHtml(m.unit||'')}</span>
        <span class="nsc-param-stat" id="${cid}-max-${_nscSid(m.name)}">—</span>
        <span class="nsc-param-stat" id="${cid}-avg-${_nscSid(m.name)}">—</span>
      </div>`
    })
    html+=`</div>`
  })
  html+=`</div></div></div>`
  container.innerHTML=html
}

function nsChartUpdateStats(cid){
  const st=_nsChartState[cid];if(!st)return
  const portData=st.parsedData.byPort[st.visiblePort];if(!portData)return
  const ts=portData.timestamps
  const{fromMs,toMs}=st
  let iStart=0,iEnd=ts.length
  if(fromMs!=null){let found=false;for(let i=0;i<ts.length;i++){if(ts[i]>=fromMs){iStart=i;found=true;break}};if(!found)iStart=ts.length}
  if(toMs!=null){let found=false;for(let i=ts.length-1;i>=iStart;i--){if(ts[i]<=toMs){iEnd=i+1;found=true;break}};if(!found)iEnd=iStart}
  const tailIdx=ts.length-1  // original ignores the last line of the file (tail=1)
  const _round=v=>v>=10?Math.round(v):Math.round(v*100)/100
  st.parsedData.metrics.forEach((m,mi)=>{
    const vals=portData.values[mi]
    const timeRel=(m.unit||'').includes('/s')
    let max=0,sum=0,cnt=0,wSum=0,wDt=0
    for(let i=iStart;i<iEnd;i++){
      if(i===tailIdx)continue
      const v=vals[i];if(!Number.isFinite(v)||v<0)continue
      if(v>max)max=v
      if(timeRel){if(i>0){const dt=ts[i]-ts[i-1];if(dt>0){wSum+=v*dt;wDt+=dt}}}
      else{sum+=v;cnt++}
    }
    const avg=timeRel?(wDt>0?wSum/wDt:0):(cnt>0?sum/cnt:0)
    const sid=_nscSid(m.name)
    const eMx=document.getElementById(cid+'-max-'+sid),eAv=document.getElementById(cid+'-avg-'+sid)
    if(eMx)eMx.textContent=_nscCommas(_round(max))
    if(eAv)eAv.textContent=_nscCommas(_round(avg))
  })
}

function nsChartUpdateRowVisuals(cid){
  const st=_nsChartState[cid];if(!st)return
  st.parsedData.metrics.forEach((m,mi)=>{
    const row=document.getElementById(cid+'-row-'+_nscSid(m.name));if(!row)return
    const vis=st.visibleMetrics.has(m.name)
    const color=_nscColor(m.name,mi,1)
    row.style.borderLeftColor=vis?color:'transparent'
    row.classList.toggle('checked',vis)
    const cb=row.querySelector('input[type=checkbox]');if(cb)cb.checked=vis
  })
}

function nsChartDraw(cid){
  const st=_nsChartState[cid];if(!st)return
  const canvas=document.getElementById(cid+'-canvas');if(!canvas)return
  const{parsedData,visiblePort,visibleMetrics,fromMs,toMs}=st
  const portData=parsedData.byPort[visiblePort];if(!portData)return
  if(st.chart){st.chart.destroy();st.chart=null}
  const ts=portData.timestamps
  let iStart=0,iEnd=ts.length
  if(fromMs!=null){let found=false;for(let i=0;i<ts.length;i++){if(ts[i]>=fromMs){iStart=i;found=true;break}};if(!found)iStart=ts.length}
  if(toMs!=null){let found=false;for(let i=ts.length-1;i>=iStart;i--){if(ts[i]<=toMs){iEnd=i+1;found=true;break}};if(!found)iEnd=iStart}
  const filteredTs=ts.slice(iStart,iEnd)
  const MAX=1500
  const yScaleArr=st.yScaleArray||new Array(parsedData.metrics.length).fill(100)
  const datasets=parsedData.metrics.map((m,mi)=>{
    const hidden=!visibleMetrics.has(m.name)
    const{xs,ys}=_nscLttb(filteredTs,portData.values[mi].slice(iStart,iEnd),MAX)
    const cap=yScaleArr[mi]===100  // original: only cap series whose Y-Scale is 100 (percentage)
    const color=_nscColor(m.name,mi,0.5)
    return{
      label:m.label,
      data:xs.map((x,i)=>{
        const y=ys[i]
        return cap&&y>100?{x,y:100,originalY:y}:{x,y}
      }),
      borderColor:color,backgroundColor:color,
      borderWidth:1,pointRadius:0,pointHoverRadius:5,pointHitRadius:5,tension:0.2,fill:false,spanGaps:false,hidden
    }
  })
  const spanMs=filteredTs.length>1?filteredTs[filteredTs.length-1]-filteredTs[0]:0
  const MNTHS=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
  const xTickCb=v=>{const d=new Date(v),hh=String(d.getHours()).padStart(2,'0'),mm=String(d.getMinutes()).padStart(2,'0');return spanMs>86400000?`${MNTHS[d.getMonth()]}${d.getDate()} ${hh}:${mm}`:`${hh}:${mm}`}
  const scales={x:{type:'linear',ticks:{maxTicksLimit:8,callback:xTickCb,maxRotation:0},grid:{color:'rgba(0,0,0,0.05)'}}}
  // Original: each series on its own hidden Y-axis (min 0, max = its Y-Scale), grid only on first axis
  datasets.forEach((dataset,mi)=>{
    scales['y-'+mi]={type:'linear',display:false,position:'left',min:0,max:yScaleArr[mi]||100,grid:{drawOnChartArea:mi===0,color:'rgba(0,0,0,0.06)'}}
    dataset.yAxisID='y-'+mi
  })
  st.chart=new Chart(canvas,{type:'line',data:{datasets},options:{
    responsive:true,maintainAspectRatio:false,animation:false,
    interaction:{intersect:false,mode:'index'},
    plugins:{
      legend:{display:false},
      tooltip:{callbacks:{
        title:items=>_nscFmtTs(items[0]?.parsed?.x||0),
        label:item=>{
          if(item.dataset.hidden)return null
          const m=parsedData.metrics[item.datasetIndex]
          const unit=m?.unit||''
          const v=item.raw?.originalY!=null?item.raw.originalY:item.parsed.y
          const valStr=typeof v==='number'?_nscCommas(Math.round(v*100)/100):'-'
          return unit&&unit!=='%'?`${item.dataset.label}: ${valStr} ${unit}`:`${item.dataset.label}: ${valStr}${unit}`
        }
      }}
    },
    scales
  }})
  const info=document.getElementById(cid+'-info')
  if(info)info.textContent=`${filteredTs.length.toLocaleString()} pts${filteredTs.length>MAX?` · LTTB→${MAX}`:''}`
  nsChartUpdateStats(cid)
}

function nsChartShow(cid){
  const st=_nsChartState[cid];if(!st)return
  const fv=document.getElementById(cid+'-from')?.value
  const tv=document.getElementById(cid+'-to')?.value
  st.fromMs=fv?new Date(fv).getTime():null
  st.toMs=tv?new Date(tv).getTime():null
  nsChartDraw(cid)
}

function nsChartReset(cid){
  const st=_nsChartState[cid];if(!st)return
  st.fromMs=null;st.toMs=null
  const portData=st.parsedData.byPort[st.visiblePort]
  if(portData?.timestamps.length){
    const fe=document.getElementById(cid+'-from'),te=document.getElementById(cid+'-to')
    if(fe)fe.value=_nscMsToDatetimeLocal(portData.timestamps[0])
    if(te)te.value=_nscMsToDatetimeLocal(portData.timestamps[portData.timestamps.length-1])
  }
  nsChartDraw(cid)
}

function nsChartSwitchPort(cid,port){
  const st=_nsChartState[cid];if(!st||st.visiblePort===port)return
  st.visiblePort=port
  const portData=st.parsedData.byPort[port]
  if(portData?.timestamps.length){
    const fe=document.getElementById(cid+'-from'),te=document.getElementById(cid+'-to')
    // Only reset datetime inputs when the user has no active filter
    if(st.fromMs==null&&st.toMs==null){
      if(fe)fe.value=_nscMsToDatetimeLocal(portData.timestamps[0])
      if(te)te.value=_nscMsToDatetimeLocal(portData.timestamps[portData.timestamps.length-1])
    }
  }
  const ri=document.getElementById(cid+'-range-info')
  if(ri){ri.textContent=`${st.hostName} - ${port} ( `+(portData?.timestamps.length?`${_nscFmtTs(portData.timestamps[0])} ~ ${_nscFmtTs(portData.timestamps[portData.timestamps.length-1])}`:'N/A ~ N/A')+` )`}
  nsChartDraw(cid)
}

function nsChartSwitchPortSel(cid){const sel=document.getElementById(cid+'-portsel');if(sel)nsChartSwitchPort(cid,sel.value)}

function nsChartToggleMetric(cid,name,visible){
  const st=_nsChartState[cid];if(!st)return
  if(visible)st.visibleMetrics.add(name);else st.visibleMetrics.delete(name)
  const mi=st.parsedData.metrics.findIndex(m=>m.name===name)
  const row=document.getElementById(cid+'-row-'+_nscSid(name))
  if(row){row.style.borderLeftColor=visible?_nscColor(name,mi,1):'transparent';row.classList.toggle('checked',visible)}
  nsChartDraw(cid)
}

function nsChartSelCat(cid,cat){
  const st=_nsChartState[cid];if(!st)return
  const metrics=st.parsedData.metrics
  if(cat==='all')metrics.forEach(m=>st.visibleMetrics.add(m.name))
  else if(cat==='none')st.visibleMetrics.clear()
  else metrics.filter(m=>_nscCat(m.name)===cat).forEach(m=>st.visibleMetrics.add(m.name))
  nsChartUpdateRowVisuals(cid)
  nsChartDraw(cid)
}

function nsChartFilter(cid,query){
  const q=query.toLowerCase().trim()
  const rows=document.getElementById(cid+'-param-rows');if(!rows)return
  rows.querySelectorAll('.nsc-param-row').forEach(r=>{r.style.display=!q||((r.dataset.label||'').toLowerCase().includes(q)||(r.dataset.metric||'').toLowerCase().includes(q))?'':'none'})
  rows.querySelectorAll('.nsc-param-group').forEach(g=>{g.style.display=[...g.querySelectorAll('.nsc-param-row')].some(r=>r.style.display!=='none')?'':'none'})
}

function nsChartToggleGroup(hdr){
  const open=hdr.textContent.startsWith('▼')
  hdr.textContent=(open?'▶':'▼')+hdr.textContent.slice(1)
  hdr.parentElement.querySelectorAll('.nsc-param-row').forEach(r=>r.style.display=open?'none':'')
}

function renderTelemetry(text){
  const lines=text.split('\n').map(l=>l.replace(/\r$/,'')).filter(l=>l.trim())
  if(lines.length<2)return '<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>telemetryData.csv is empty or invalid.</span></div>'
  const headers=lines[0].split(';')
  const rows=lines.slice(1).map(l=>l.split(';'))

  let html=`<div class="card"><div class="card-title">📡 Telemetry Data <span style="font-weight:400;font-size:11px;color:#605E5C;">${rows.length} rows &nbsp;|&nbsp; telemetryData.csv</span></div>
  <div style="overflow-x:auto;max-height:calc(100vh - 160px);overflow-y:auto;">
  <table class="data-table" style="white-space:nowrap;width:auto;min-width:100%;">
  <thead style="position:sticky;top:0;z-index:5;"><tr>`
  for(const h of headers)html+=`<th>${escHtml(h)}</th>`
  html+=`</tr></thead><tbody>`

  for(const row of rows){
    const isDeprecated=row[2]==='1'
    html+=`<tr${isDeprecated?' style="opacity:0.5;"':''}>`
    for(let i=0;i<headers.length;i++){
      const val=row[i]??''
      if(i===2){
        html+=`<td>${val==='1'?tag('tag-warn','deprecated'):tag('tag-green','active')}</td>`
      } else {
        html+=`<td><span class="mono">${escHtml(val)}</span></td>`
      }
    }
    html+=`</tr>`
  }
  html+=`</tbody></table></div></div>`
  return html
}

function renderTopologyApp(data,container){
  container.innerHTML=''
  const tabBar=document.createElement('div')
  tabBar.style.cssText='display:flex;border-bottom:1px solid #EDEBE9;background:#F3F2F1;padding:0 12px;overflow-x:auto;white-space:nowrap;position:sticky;top:0;z-index:10;'
  container.appendChild(tabBar)
  const panelsDiv=document.createElement('div')
  panelsDiv.style.cssText='padding:16px;'
  container.appendChild(panelsDiv)
  const tabs=[{key:'dashboard',label:'Dashboard',icon:'📊'},...data.hosts.map(h=>({key:'host-'+h.name,label:h.name,icon:'🖥️'})),{key:'raw-tree',label:'Raw Tree',icon:'🌲'}]
  function switchTab(key){
    tabBar.querySelectorAll('button').forEach(b=>{const a=b.dataset.key===key;b.style.color=a?'#0078D4':'#605E5C';b.style.borderBottom=a?'2px solid #0078D4':'2px solid transparent';b.style.fontWeight=a?'600':'normal';b.style.background=a?'#EFF6FC':'transparent'})
    panelsDiv.querySelectorAll('.topo-panel').forEach(p=>{p.style.display=p.dataset.key===key?'block':'none'})
    if(key==='dashboard'&&data.replicationRows.length)requestAnimationFrame(()=>drawTopology(data))
  }
  for(const t of tabs){const btn=document.createElement('button');btn.dataset.key=t.key;btn.style.cssText='display:inline-flex;align-items:center;gap:5px;height:36px;padding:0 14px;border:none;border-bottom:2px solid transparent;background:transparent;font-family:inherit;font-size:12px;color:#605E5C;cursor:pointer;white-space:nowrap;';btn.innerHTML=`${t.icon} ${escHtml(t.label)}`;btn.onclick=()=>switchTab(t.key);tabBar.appendChild(btn)}
  const dashPanel=document.createElement('div');dashPanel.className='topo-panel';dashPanel.dataset.key='dashboard';dashPanel.innerHTML=renderDashboard(data);panelsDiv.appendChild(dashPanel)
  if(data.replicationRows.length)requestAnimationFrame(()=>drawTopology(data))
  for(const h of data.hosts){const hPanel=document.createElement('div');hPanel.className='topo-panel';hPanel.dataset.key='host-'+h.name;hPanel.style.display='none';const pid=`hp-${h.name.replace(/[^a-z0-9]/gi,'-')}`;hPanel.innerHTML=renderHostPanel(h,pid);panelsDiv.appendChild(hPanel)}
  const rtPanel=document.createElement('div');rtPanel.className='topo-panel';rtPanel.dataset.key='raw-tree';rtPanel.style.display='none';rtPanel.innerHTML=`<input id="rawSearch" placeholder="🔍 Filter nodes…" oninput="applyTreeSearch(this.value)"><div id="rawTree">${data.rawTree.map(n=>renderTreeNode(n,0)).join('')}</div>`;panelsDiv.appendChild(rtPanel)
  switchTab('dashboard')
}

// ══════════════════════════════════════════════════════════════════════════
// HSI — HANASupportInfo Integration
// ══════════════════════════════════════════════════════════════════════════

// ── Minimal Markdown renderer (for md_* files) ────────────────────────────
function mdInline(raw){
  let s=escHtml(raw)
  s=s.replace(/`([^`]+)`/g,'<code style="background:#F3F2F1;padding:1px 4px;border-radius:2px;font-family:Consolas,monospace;font-size:0.9em;">$1</code>')
  s=s.replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>')
  s=s.replace(/__([^_]+)__/g,'<strong>$1</strong>')
  s=s.replace(/\*([^*\n]+)\*/g,'<em>$1</em>')
  s=s.replace(/(?<![a-zA-Z0-9])_([^_\n]+?)_(?![a-zA-Z0-9])/g,'<em>$1</em>')
  s=s.replace(/\[([^\]]+)\]\(([^)]+)\)/g,'<a href="$2" style="color:#0078D4;" target="_blank">$1</a>')
  s=s.replace(/<strong>WARNING:<\/strong>/g,'<strong style="color:#A4262C;">WARNING:</strong>')
  s=s.replace(/<strong>PASSED:<\/strong>/g,'<strong style="color:#107C10;">PASSED:</strong>')
  return s
}
function _hsiCopyContent(btn){
  const area=btn.closest('.hsi-toc').parentElement
  const text=_cleanCopiedText(_domToClipboardText(area))
  navigator.clipboard.writeText(text).then(()=>{
    const orig=btn.textContent
    btn.textContent='✓ Copied!'
    btn.style.color='#107C10'
    setTimeout(()=>{btn.textContent=orig;btn.style.color=''},1800)
  }).catch(()=>{})
}
function _cleanCopiedText(text){
  text=text.replace(/^\s*[▲↑]\s*TOP\s*$/gm,'')
  // Join all continuation lines of WARNING/PASSED/FAILED blocks into one line each
  text=text.replace(/((?:WARNING|PASSED|FAILED):[^\n]*)(\n(?!(?:WARNING|PASSED|FAILED):|\n)[^\n]*)*/g,
    m=>m.replace(/\n\s*/g,' ').trim()
  )
  text=text.replace(/\n{3,}/g,'\n\n')
  return text.trim()
}
function _domToClipboardText(el){
  const parts=[]
  _walkForCopy(el,parts)
  return parts.join('\n').replace(/\n{3,}/g,'\n\n').trim()
}
function _walkForCopy(el,parts){
  for(const node of el.childNodes){
    if(node.nodeType===Node.TEXT_NODE){const t=node.textContent;if(t.trim())parts.push(t);continue}
    if(node.nodeType!==Node.ELEMENT_NODE) continue
    const cls=node.className||''
    const tag=node.tagName
    // Skip TOC navigation
    if(cls.includes('hsi-toc')) continue
    // Skip ALL top-anchor links (class="top-link" or href="#hsi-top")
    if(tag==='A' && (cls.includes('top-link')||node.getAttribute('href')==='#hsi-top')) continue
    // Section headers: extract text, skip top-link children
    if(cls.includes('hsi-h4')){
      const headText=Array.from(node.childNodes)
        .filter(n=>!(n.nodeType===Node.ELEMENT_NODE&&(n.className?.includes('top-link')||n.getAttribute?.('href')==='#hsi-top')))
        .map(n=>n.textContent).join('').trim()
      if(headText){parts.push('');parts.push(headText);parts.push('─'.repeat(Math.min(headText.length,80)))}
      continue
    }
    // Pre blocks: verbatim
    if(tag==='PRE'){const t=node.innerText||node.textContent;if(t.trim())parts.push(t);continue}
    // HR
    if(tag==='HR'){parts.push('─'.repeat(40));continue}
    // Tables: column-aligned
    if(tag==='TABLE'){parts.push(_tableToAlignedText(node));continue}
    // Recurse
    _walkForCopy(node,parts)
  }
}
function _tableToAlignedText(table){
  const rows=Array.from(table.querySelectorAll('tr')).map(tr=>
    Array.from(tr.querySelectorAll('th,td')).map(cell=>
      (cell.innerText||cell.textContent||'').replace(/\s+/g,' ').trim()
    )
  )
  if(!rows.length) return ''
  const colCount=Math.max(...rows.map(r=>r.length))
  const widths=Array.from({length:colCount},(_,ci)=>
    Math.max(...rows.map(r=>(r[ci]||'').length))
  )
  return rows.map(r=>r.map((c,i)=>c.padEnd(widths[i])).join('  ')).join('\n')
}
function renderMdTable(lines){
  const rows=lines.map(l=>l.trim().replace(/^\||\|$/g,'').split('|').map(c=>c.trim()))
  const sepIdx=rows.findIndex(r=>r.every(c=>/^[-: ]+$/.test(c)))
  const head=rows[0]||[]
  const body=rows.slice(sepIdx>=0?sepIdx+1:1)
  let t='<table style="border-collapse:collapse;font-size:12px;margin:10px 0;width:100%;">'
  t+='<thead><tr>'+head.map(c=>`<th style="border:1px solid #EDEBE9;padding:6px 10px;background:#F3F2F1;font-weight:600;text-align:left;white-space:nowrap;">${mdInline(c)}</th>`).join('')+'</tr></thead>'
  t+='<tbody>'+body.map((r,ri)=>'<tr>'+r.map(c=>`<td style="border:1px solid #EDEBE9;padding:5px 10px;${ri%2?'background:#FAFAFA;':''}">${mdInline(c)}</td>`).join('')+'</tr>').join('')+'</tbody>'
  return t+'</table>'
}
function renderMarkdown(md){
  if(!md) return ''
  const lines=md.replace(/\r\n/g,'\n').replace(/\r/g,'\n').split('\n')
  // First pass: collect H1/H2 headings for TOC and assign anchors (skip inside code fences)
  const headAnchors=new Map()  // line-index → anchor-id
  const tocEntries=[]
  let anchorCtr=0,inFence=false
  for(let li=0;li<lines.length;li++){
    if(/^```/.test(lines[li].trim())){inFence=!inFence;continue}
    if(inFence)continue
    const hm=lines[li].match(/^(#{1,2})\s+(.+)/)
    if(hm){
      const id=`hsi-md-${anchorCtr++}`
      headAnchors.set(li,id)
      const lvl=hm[1].length
      const text=hm[2].replace(/[*_`[\]]/g,'').trim()
      tocEntries.push(`<li style="${lvl>1?'padding-left:12px;':''}"><a href="#${id}">${escHtml(text)}</a></li>`)
    }
  }
  const TOP_BTN=`<a href="#hsi-top" style="font-size:0.76em;text-decoration:none;color:#6c757d;padding:2px 8px;border:1px solid #dee2e6;border-radius:12px;white-space:nowrap;flex-shrink:0;">▲ TOP</a>`
  let html=tocEntries.length>1
    ?`<div id="hsi-top" class="hsi-toc"><strong>Contents</strong><button onclick="_hsiCopyContent(this)" style="float:right;font-size:0.72em;color:#6c757d;background:none;border:1px solid #dee2e6;border-radius:4px;padding:1px 8px;cursor:pointer;line-height:1.6;">📋 Copy</button><ul>${tocEntries.join('')}</ul></div>`
    :`<a id="hsi-top"></a>`
  let i=0
  while(i<lines.length){
    const line=lines[i]
    // Fenced code block
    if(/^```/.test(line.trim())){
      const codeLines=[];i++
      while(i<lines.length&&!/^```/.test(lines[i].trim())){codeLines.push(lines[i]);i++}
      i++
      const codeHtml=codeLines.map(l=>{
        let s=escHtml(l)
        s=s.replace(/\[([^\]]+)\]\(([^)]+)\)/g,'<a href="$2" style="color:#0078D4;text-decoration:none;" target="_blank">$1</a>')
        if(/WARNING:/.test(l)) return `<span class="hsi-line-warn">${s}</span>`
        if(/PASSED:/.test(l)) return `<span class="hsi-line-pass">${s}</span>`
        if(/FAILED:/.test(l)) return `<span style="display:block;color:#721c24;">${s}</span>`
        return s
      }).join('\n')
      html+=`<pre style="background:#F3F2F1;border:1px solid #EDEBE9;border-radius:3px;padding:10px 12px;white-space:pre-wrap;word-break:break-word;font-family:Consolas,monospace;font-size:11px;line-height:1.5;margin:8px 0;"><code>${codeHtml}</code></pre>`
      continue
    }
    // Heading
    const hm=line.match(/^(#{1,6})\s+(.+)/)
    if(hm){
      const lvl=hm[1].length
      const sz=['1.5em','1.3em','1.15em','1.05em','1em','1em'][lvl-1]
      const anchor=headAnchors.get(i)
      if(anchor){
        html+=`<h${lvl} id="${anchor}" style="margin:18px 0 6px;font-size:${sz};font-weight:700;color:#1a1a1a;display:flex;align-items:center;justify-content:space-between;"><span>${mdInline(hm[2])}</span>${TOP_BTN}</h${lvl}>`
      }else{
        const bb=lvl<=2?'border-bottom:1px solid #EDEBE9;padding-bottom:4px;':''
        html+=`<h${lvl} style="margin:${lvl<=2?18:12}px 0 6px;font-size:${sz};font-weight:${lvl<=2?700:600};${bb}color:#1a1a1a;">${mdInline(hm[2])}</h${lvl}>`
      }
      i++;continue
    }
    // Horizontal rule
    if(/^[-*_]{3,}\s*$/.test(line)){html+='<hr style="border:none;border-top:1px solid #EDEBE9;margin:14px 0;">';i++;continue}
    // Blockquote
    if(/^>\s/.test(line)){
      const bqLines=[]
      while(i<lines.length&&/^>\s?/.test(lines[i])){bqLines.push(lines[i].replace(/^>\s?/,''));i++}
      html+=`<blockquote style="border-left:3px solid #0078D4;margin:8px 0;padding:4px 12px;background:#F5F9FF;color:#323130;">${bqLines.map(l=>mdInline(l)).join('<br>')}</blockquote>`
      continue
    }
    // Table — pipe at line start (pipe-fenced rows with or without separator)
    if(line.trimStart().startsWith('|')){
      const tLines=[]
      while(i<lines.length&&lines[i].trimStart().startsWith('|')){tLines.push(lines[i]);i++}
      html+=renderMdTable(tLines);continue
    }
    // Unordered list
    if(/^[-*+]\s/.test(line)){
      const items=[]
      while(i<lines.length&&(/^[-*+]\s/.test(lines[i])||/^\s{2,}[-*+]\s/.test(lines[i]))){
        if(/^[-*+]\s/.test(lines[i]))items.push(lines[i].replace(/^[-*+]\s+/,'').trim())
        i++
      }
      html+='<ul style="margin:6px 0;padding-left:22px;">'+items.map(it=>`<li style="margin:2px 0;">${mdInline(it)}</li>`).join('')+'</ul>'
      continue
    }
    // Ordered list
    if(/^\d+\.\s/.test(line)){
      const items=[]
      while(i<lines.length&&/^\d+\.\s/.test(lines[i])){items.push(lines[i].replace(/^\d+\.\s+/,'').trim());i++}
      html+='<ol style="margin:6px 0;padding-left:22px;">'+items.map(it=>`<li style="margin:2px 0;">${mdInline(it)}</li>`).join('')+'</ol>'
      continue
    }
    // Blank line
    if(line.trim()===''){i++;continue}
    // Paragraph
    const paraLines=[]
    while(i<lines.length&&lines[i].trim()!==''&&!/^#{1,6}\s/.test(lines[i])&&!/^[-*+]\s/.test(lines[i])&&!/^\d+\.\s/.test(lines[i])&&!/^```/.test(lines[i].trim())&&!/^[-*_]{3,}\s*$/.test(lines[i])&&!/^>\s/.test(lines[i])&&!lines[i].includes('|')){
      paraLines.push(lines[i]);i++
    }
    if(paraLines.length){
      const _pWarn = /^\*\*WARNING:\*\*/.test(paraLines[0].trimStart())
      const _pPass = /^\*\*PASSED:\*\*/.test(paraLines[0].trimStart())
      const _pFail = /^\*\*FAILED:\*\*/.test(paraLines[0].trimStart())
      const _lineCol = _pWarn ? 'color:#A4262C;' : _pPass ? 'color:#107C10;' : _pFail ? 'color:#721c24;' : ''
      html+=`<p style="margin:6px 0;line-height:1.6;${_lineCol}">${paraLines.map(l=>mdInline(l)).join('<br>')}</p>`
    } else i++ // safety: skip unrecognized line to prevent infinite loop
  }
  return html
}

// Fixed tab order + group definitions (mirrors the bash script)
const HSI_ORDER = [
  'GROUP:START',
  'GROUP:OS_Information',
  'GROUP:Filesystemdetails',
  'GROUP:Volumes',
  'GROUP:Network',
  'Users_Groups.log',
  'Security.log',
  'Backup.log',
  'HANA_DB.log',
  'GROUP:HANA_Custom_Config',
  'GROUP:Replication',
  'GROUP:SLD',
  'SDA.log',
  'Warning_Overview.log',
]
const HSI_GROUPS_BASE = {
  'START': ['00_Initialization.log','01_Overview.log'],
  'OS_Information': ['Host_Information.log','CPU.log','Memory.log'],
  'Filesystemdetails': ['Filesystemdetails_General.log','Filesystemdetails_Permissions.log','Filesystemdetails.log'],
  'Volumes': ['DATA_Volume.log','LOG_Volume.log','SHARED_Volume.log','var_tmp.log'],
  'Network': ['Network_Test.log','Network_OS.log','Network_HANA.log'],
  'Replication': ['Replication_Overview.log','Replication_Statistics.log'],
  'SLD': ['SLD.log','sld_related_nameserver-trace-analyze.log'],
}

async function _hsiScanConfigFolder(configDir, s, dirHandle){
  const hsiConfigData = {databases:[], refHandles:{}, parsedRef:null}
  const dbDirNames=[], dbDirSet=new Set()
  try{for await(const[n,h]of configDir.entries()){if(h.kind==='directory'&&n!=='reference'){dbDirNames.push(n);dbDirSet.add(n)}}}catch(e){}
  if(!dbDirSet.has('SYSTEMDB'))dbDirNames.push('SYSTEMDB')
  const _hsiSidM=dirHandle.name.match(/^HSI_([A-Z][A-Z0-9]{1,})_/i)
  if(_hsiSidM){const g='DB_'+_hsiSidM[1].toUpperCase();if(!dbDirSet.has(g))dbDirNames.push(g)}
  try{
    const refDir=await configDir.getDirectoryHandle('reference')
    try{for await(const[n,h]of refDir.entries()){if(h.kind==='file'&&n.endsWith('.ini'))hsiConfigData.refHandles[n]=h}}catch(e){}
    for(const fn of HANA_INI_FILES){if(!hsiConfigData.refHandles[fn]){try{hsiConfigData.refHandles[fn]=await refDir.getFileHandle(fn)}catch(e){}}}
  }catch(e){}
  for(const dbName of dbDirNames){
    try{
      const dbDir=await configDir.getDirectoryHandle(dbName)
      const iniHandles=[], found=new Set()
      try{for await(const[fn,fh]of dbDir.entries()){if(fh.kind==='file'&&fn.endsWith('.ini')){iniHandles.push({name:fn,handle:fh});found.add(fn)}}}catch(e){}
      for(const fn of HANA_INI_FILES){if(!found.has(fn)){try{const fh=await dbDir.getFileHandle(fn);iniHandles.push({name:fn,handle:fh})}catch(e){}}}
      if(iniHandles.length){iniHandles.sort((a,b)=>a.name.localeCompare(b.name));hsiConfigData.databases.push({name:dbName,iniHandles})}
    }catch(e){}
  }
  hsiConfigData.databases.sort((a,b)=>a.name==='SYSTEMDB'?-1:b.name==='SYSTEMDB'?1:a.name.localeCompare(b.name))
  if(hsiConfigData.databases.length) s.hsiConfigData=hsiConfigData
}

async function _hsiScanLcmFolder(lcmRoot, s){
  const lcmData = {tools:[]}
  for await(const [tname,thandle] of lcmRoot.entries()){
    if(thandle.kind!=='directory') continue
    const tool={name:tname,handle:thandle,flatFiles:[],opFolders:[]}
    for await(const [fname,fhandle] of thandle.entries()){
      if(fhandle.kind==='file') tool.flatFiles.push({name:fname,handle:fhandle})
      else if(fhandle.kind==='directory'){
        const opFiles=[]
        try{for await(const [ofname,ofhandle] of fhandle.entries()){if(ofhandle.kind==='file')opFiles.push({name:ofname,handle:ofhandle})}}catch(e){}
        opFiles.sort((a,b)=>a.name.localeCompare(b.name))
        tool.opFolders.push({name:fname,handle:fhandle,files:opFiles})
      }
    }
    tool.flatFiles.sort((a,b)=>a.name.localeCompare(b.name))
    tool.opFolders.sort((a,b)=>b.name.localeCompare(a.name))
    lcmData.tools.push(tool)
  }
  lcmData.tools.sort((a,b)=>a.name.localeCompare(b.name))
  if(lcmData.tools.length) s.hsiLcmLogsData=lcmData
}

function _hsiParseDynGroups(s){
  const groupMap = new Map()
  function ensureGroup(order, name){
    if(!groupMap.has(name)) groupMap.set(name, {order, displayName:name.replace(/_/g,' '), name, tabs:[]})
    return groupMap.get(name)
  }
  // Files from temp/ matching NN-GroupName--MM-TabName.(md|log)
  // Use handle.name for original casing (s.hsiFiles keys are lowercase)
  for(const [fname, handle] of Object.entries(s.hsiFiles)){
    const srcName = (handle && handle.name) || fname
    const m = srcName.match(/^(\d+)-(.+?)--(\d+)-(.+)\.(md|log)$/i)
    if(!m) continue
    const grp = ensureGroup(parseInt(m[1]), m[2])
    grp.tabs.push({
      order:parseInt(m[3]), id:'dyntab-'+fname, label:m[4].replace(/_/g,' '),
      type: m[4].toLowerCase().includes('permissions') ? 'dyn-perm' : 'dyn-md',
      file:fname, handle
    })
  }
  // Root tab-folders: NN-GroupName--MM-FolderName (already properly cased from filesystem)
  for(const rf of s.hsiRootFolders){
    if(!rf.isTabFolder) continue
    const grp = ensureGroup(rf.order, rf.groupName)
    grp.tabs.push({
      order:rf.tabOrder, id:'dyntabfol-'+rf.rawName, label:rf.tabName.replace(/_/g,' '),
      type:'dyn-explorer', handle:rf.handle
    })
  }
  // Top-level numbered folders (no --): merge into existing tab-group if same name exists
  for(const rf of s.hsiRootFolders){
    if(rf.isTabFolder) continue
    const isConfig = /configuration/i.test(rf.folderName) && s.hsiConfigData
    const isLcm = /lcm/i.test(rf.folderName) && s.hsiLcmLogsData
    const sameGrp = [...groupMap.values()].find(g => !g.isTopLevel && g.name.toLowerCase() === rf.folderName.toLowerCase())
    if(sameGrp){
      // Merge folder as extra tab inside the existing group
      sameGrp.tabs.push({
        order: isConfig ? 0 : 999,
        id: 'dyntabfol-top-'+rf.rawName,
        label: isConfig ? 'HANA INI Config' : rf.folderName.replace(/_/g,' '),
        type: isConfig ? 'dyn-config' : 'dyn-explorer',
        handle: rf.handle
      })
    } else {
      groupMap.set('__top__'+rf.folderName, {
        order:rf.order, displayName:rf.folderName.replace(/_/g,' '), name:rf.folderName,
        isTopLevel:true, type:isConfig?'dyn-config':isLcm?'lcm-logs':'dyn-explorer',
        handle:rf.handle, tabs:[]
      })
    }
  }
  return [...groupMap.values()]
    .filter(g => g.tabs.length > 0 || g.isTopLevel)
    .sort((a,b) => a.order - b.order)
    .map(g => { g.tabs.sort((a,b)=>a.order-b.order); return g })
}

async function loadHSIFolder(existingHandle){
  try{
    const dirHandle = existingHandle || await window.showDirectoryPicker({mode:'read',id:'load-hsi',...(_lastPickedHandle?{startIn:_lastPickedHandle}:{})})
    _lastPickedHandle = dirHandle
    try{_trackRecentPath(dirHandle._path)}catch(e){}
    const sid = newSessionId()
    const color = FSID_COLORS[fsidSessions.length % FSID_COLORS.length]
    const s = {
      id: sid, label: dirHandle.name, color, captureInfo: '',
      type: 'hsi',
      hsiFiles: {},        // filename.toLowerCase() -> FileSystemFileHandle
      hsiCustomConfig: [], // ['90_DB_X.log', ...]
      hsiMeta: {},         // { sid, hostname, version, kba, runDate }
      hsiConfigData: null, // { databases:[{name,iniHandles}], refHandles:{}, parsedRef:null } from Configuration/
      hsiLcmLogsData: null, // { tools:[{name, flatFiles:[{name,handle}], opFolders:[{name,files:[{name,handle}]}]}] }
      hsiMdFiles: {},       // filename.toLowerCase() -> FileSystemFileHandle for md_* files
      hsiZipFsids: [],      // [{name}] — ZIP files found in FSIDs/ that need extraction
      hsiRootFolders: [],   // [{order,...}] — numbered dirs in HSI root (new format)
      hsiDynFormat: false,  // true when new NN-Group--MM-Tab.md format detected
      hsiDynGroups: [],     // [{order, displayName, name, tabs,...}] — dynamic menu structure
      hsiDirHandle: dirHandle,
      // FSID fields unused but keep shape consistent
      loadedFiles:{}, loadedFolderName: dirHandle.name,
      versionHistoryHandle:null, configFileHandles:[], configRefHandles:{}, configRefData:{},
      telemetryHandle:null, nsHistoryHandles:[], rteDumpHandles:[], rteDumpScannedPaths:[], rteDumpHdbFound:false, crashDumpHandles:[],
      topoData:null
    }
    // Scan temp/ subfolder
    let tempHandle = null
    try{ tempHandle = await dirHandle.getDirectoryHandle('temp') }catch(e){}
    if(!tempHandle){
      // maybe the user selected the temp folder directly
      for await(const [name, handle] of dirHandle.entries()){
        if(handle.kind==='file' && name.endsWith('.log')) s.hsiFiles[name.toLowerCase()] = handle
        if(handle.kind==='file' && name.toLowerCase().startsWith('md_')) s.hsiMdFiles[name.toLowerCase()] = handle
        if(handle.kind==='file' && name.endsWith('.md') && !name.toLowerCase().startsWith('md_')) s.hsiFiles[name.toLowerCase()] = handle
      }
    } else {
      for await(const [name, handle] of tempHandle.entries()){
        if(handle.kind==='file' && name.endsWith('.log')){
          s.hsiFiles[name.toLowerCase()] = handle
          if(name.startsWith('90_') && name !== '99-LOGFILES.log') s.hsiCustomConfig.push(name)
        }
        if(handle.kind==='file' && name.toLowerCase().startsWith('md_')) s.hsiMdFiles[name.toLowerCase()] = handle
        if(handle.kind==='file' && name.endsWith('.md') && !name.toLowerCase().startsWith('md_')){
          s.hsiFiles[name.toLowerCase()] = handle
          if(name.startsWith('90_') && name !== '99-LOGFILES.md') s.hsiCustomConfig.push(name)
        }
      }
    }
    s.hsiCustomConfig.sort()

    // Scan Configuration/ folder (new HSI format: SYSTEMDB/, DB_X/, reference/)
    try{
      const configDir = await dirHandle.getDirectoryHandle('Configuration')
      await _hsiScanConfigFolder(configDir, s, dirHandle)
    }catch(e){}

    // Try to extract SID + hostname + version + KBA + run date from init log
    try{
      const initHandle = hsiResolveFile(s,'00_initialization_overview.log')?.handle
        || s.hsiFiles[Object.keys(s.hsiFiles).find(k => /^\d+-[^-].*--\d+-.*initialization/i.test(k)) || '']
      if(initHandle){
        const f = await initHandle.getFile()
        const txt = await f.text()
        const sidM     = txt.match(/^SID:\s+([A-Z0-9]{3})\s*$/im)
        const verKbaM  = txt.match(/-\s*HANASupportInfo\s*-\s*(.+?)\s*-\s*KBA:\s*(\d+)/i)
        const hostM    = txt.match(/Static Hostname:\s*(\S+)/i)
        const runM     = txt.match(/##\s*Start command at:\s*(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})/i)
        s.hsiMeta = {
          sid:     sidM?.[1]  || '',
          hostname:hostM?.[1] || '',
          version: verKbaM?.[1] || '',
          kba:     verKbaM?.[2] || '3218277',
          runDate: runM?.[1]  || ''
        }
        if(s.hsiMeta.sid) s.captureInfo = 'SID: '+s.hsiMeta.sid+(s.hsiMeta.hostname?' · '+s.hsiMeta.hostname:'')
      }
    }catch(e){}

    // Extract HANA version + OS version from START → Overview file
    try{
      const _ovH=(()=>{
        const dk=Object.keys(s.hsiFiles).find(k=>/\d+-start--\d+-overview\.(md|log)$/i.test(k))
        if(dk)return s.hsiFiles[dk]
        const old=hsiResolveFile(s,'01_Overview.log')
        if(old)return old.handle
        const leg=hsiResolveFile(s,'00_initialization_overview.log')
        if(leg)return leg.handle
        return null
      })()
      if(_ovH){
        const _ovTxt=await(await _ovH.getFile()).text()
        const mdHanaVer=_ovTxt.match(/\|\s*HANA Database version\s*\|\s*([^|\r\n]+?)\s*\|/i)
        const mdOsVer  =_ovTxt.match(/\|\s*OS Version\s*\|\s*([^|\r\n]+?)\s*\|/i)
        const mdKernel =_ovTxt.match(/\|\s*Kernel release\s*\|\s*([^|\r\n]+?)\s*\|/i)
        const txHanaVer=_ovTxt.match(/HANA Database version[^:]*:\s+([\d.]+)/i)
        const txOsVer  =_ovTxt.match(/OS Version[^:]*:\s+(.+)/i)
        const txKernel =_ovTxt.match(/Kernel release[^:]*:\s+(.+)/i)
        const hv=(mdHanaVer?.[1]||txHanaVer?.[1]||'').trim()||null
        const ov=[
          (mdOsVer?.[1]||txOsVer?.[1]||'').trim(),
          (mdKernel?.[1]||txKernel?.[1]||'').trim()
        ].filter(Boolean).join(' / ')||null
        if(hv)s.hsiMeta.hanaVersion=hv
        if(ov)s.hsiMeta.osVersion=ov
      }
    }catch(e){}

    fsidSessions.push(s)
    activeFsidId = sid
    renderNavTree() // early render — gives immediate visual feedback before FSID scanning

    // ── Scan FSIDs/ subfolder and load each as a child FSID session ──────────
    try{
      const fsidsDir = await dirHandle.getDirectoryHandle('FSIDs')
      for await(const [name, handle] of fsidsDir.entries()){
        if(handle.kind !== 'directory'){
          // Collect ZIP archives for display in the nav (needs manual extraction)
          if(/\.(zip|tar\.gz|tar|gz)$/i.test(name)) s.hsiZipFsids.push({name})
          continue
        }
        // treat each subfolder as an FSID dump
        const childSid = newSessionId()
        const childColor = s.color  // same color as parent HSI
        const cs = {
          id: childSid, label: name, color: childColor, captureInfo: '',
          type: 'fsid', hsiParentId: sid,  // link to parent HSI session
          loadedFiles:{}, loadedFolderName: name,
          versionHistoryHandle:null, configDirHandle:null, _configScanned:false, configFileHandles:[], configRefHandles:{}, configRefData:{},
          telemetryHandle:null, nsHistoryHandles:[], availabilityHandles:[], rteDumpHandles:[], rteDumpScannedPaths:[], rteDumpHdbFound:false, crashDumpHandles:[],
          hostsFileHandle:null, topoData:null, traceExplorerData:null
        }
        for await(const [fname, fh] of handle.entries()){
          if(fh.kind==='file') cs.loadedFiles[fname.toLowerCase()] = fh
        }
        // SYS/global/hdb/versionhistory.csv
        try{
          const sys=await handle.getDirectoryHandle('SYS')
          const global=await sys.getDirectoryHandle('global')
          const hdb=await global.getDirectoryHandle('hdb')
          try{cs.versionHistoryHandle=await hdb.getFileHandle('versionhistory.csv')}catch(e){}
          try{
            const custom=await hdb.getDirectoryHandle('custom')
            cs.configDirHandle=await custom.getDirectoryHandle('config')
          }catch(e){}
          try{
            const exe=await sys.getDirectoryHandle('exe')
            const hdbExe=await exe.getDirectoryHandle('hdb')
            const refConfig=await hdbExe.getDirectoryHandle('config')
            const _rf=new Set()
            try{for await(const[fn,fh]of refConfig.entries()){if(fh.kind==='file'&&fn.endsWith('.ini')){cs.configRefHandles[fn]=fh;_rf.add(fn)}}}catch(e){}
            for(const fn of HANA_INI_FILES){if(!_rf.has(fn)){try{cs.configRefHandles[fn]=await refConfig.getFileHandle(fn)}catch(e){}}}
          }catch(e){}
        }catch(e){}
        try{const etcDir=await handle.getDirectoryHandle('etc');cs.hostsFileHandle=await etcDir.getFileHandle('hosts')}catch(e){}
        cs.telemetryHandle = cs.loadedFiles['telemetrydata.csv']||null
        // nameserver_history + rtedumps
        try{
          for await(const [n1,h1] of handle.entries()){
            if(h1.kind!=='directory'||!/^HDB\d\d$/.test(n1))continue
            for await(const [n2,h2] of h1.entries()){
              if(h2.kind!=='directory')continue
              try{const trace=await h2.getDirectoryHandle('trace');const fh=await trace.getFileHandle('nameserver_history.trc');cs.nsHistoryHandles.push({hostName:n2,handle:fh})}catch(e){}
              try{const trace=await h2.getDirectoryHandle('trace');for await(const[fn,fh]of trace.entries()){if(fh.kind==='file'&&fn.startsWith('system_availability_')&&fn.endsWith('.trc')){cs.availabilityHandles.push({hostName:n2,handle:fh});break}}}catch(e){}
              try{
                const trace=await h2.getDirectoryHandle('trace')
                const tracePath=`${n1}/${n2}/trace`
                let foundHere=false
                for await(const [fname,fh] of trace.entries()){
                  if(fh.kind==='file'&&fname.includes('.rtedump.')){const parsed=parseRteDumpFilename(fname);if(parsed){cs.rteDumpHandles.push({...parsed,handle:fh,scannedPath:tracePath});foundHere=true}}
                  else if(fh.kind==='file'&&fname.includes('.crashdump.')){const parsed=parseCrashDumpFilename(fname);if(parsed)cs.crashDumpHandles.push({...parsed,handle:fh,scannedPath:tracePath})}
                  else if(fh.kind==='directory'&&fname.startsWith('DB_')){const ttp=`${tracePath}/${fname}`;let foundTenant=false;try{for await(const [tf,th] of fh.entries()){if(th.kind==='file'&&tf.includes('.rtedump.')){const parsed=parseRteDumpFilename(tf);if(parsed){cs.rteDumpHandles.push({...parsed,handle:th,tenant:fname.replace(/^DB_/,''),scannedPath:ttp});foundTenant=true}}else if(th.kind==='file'&&tf.includes('.crashdump.')){const parsed=parseCrashDumpFilename(tf);if(parsed)cs.crashDumpHandles.push({...parsed,handle:th,tenant:fname.replace(/^DB_/,''),scannedPath:ttp})}}}catch(e){};if(foundTenant)cs.rteDumpScannedPaths.push(ttp)}
                }
                if(foundHere)cs.rteDumpScannedPaths.push(tracePath)
              }catch(e){}
            }
          }
          cs.nsHistoryHandles.sort((a,b)=>a.hostName.localeCompare(b.hostName))
          cs.availabilityHandles.sort((a,b)=>a.hostName.localeCompare(b.hostName))
          cs.rteDumpScannedPaths=[...new Set(cs.rteDumpScannedPaths)]
          cs.rteDumpHandles.sort((a,b)=>{const h=a.virtualHost.localeCompare(b.virtualHost);if(h!==0)return h;const sv=a.serviceName.localeCompare(b.serviceName);if(sv!==0)return sv;return b.datetime.localeCompare(a.datetime)})
          cs.rteDumpHandles.forEach((d,i)=>d._idx=i)
          cs.crashDumpHandles.sort((a,b)=>{const h=a.virtualHost.localeCompare(b.virtualHost);if(h!==0)return h;const sv=a.serviceName.localeCompare(b.serviceName);if(sv!==0)return sv;return b.datetime.localeCompare(a.datetime)})
          cs.crashDumpHandles.forEach((d,i)=>d._idx=i)
        }catch(e){}
        // capture info from log.txt
        try{const logH=cs.loadedFiles['log.txt'];if(logH){const lf=await logH.getFile();const lt=await lf.text();const wl=lt.split('\n').find(l=>l.trim().startsWith('Writing to file'));if(wl){const m=wl.match(/fullsysteminfodump_[^_]+_[^_]+_(.+?)_(\d{4})_(\d{2})_(\d{2})_(\d{2})_(\d{2})_(\d{2})\.(zip|tar)/);if(m)cs.captureInfo=`captured on ${m[1]} at ${m[2]}-${m[3]}-${m[4]} ${m[5]}:${m[6]}:${m[7]} UTC`}}}catch(e){}
        // trace explorer: server dirs in HDB<instance>
        try{
          for await(const[n1,h1]of handle.entries()){
            if(h1.kind!=='directory'||!/^HDB\d\d$/.test(n1))continue
            const servers=[]
            for await(const[n2,h2]of h1.entries()){if(h2.kind==='directory')servers.push({name:n2,handle:h2})}
            servers.sort((a,b)=>a.name.localeCompare(b.name))
            if(servers.length){cs.traceExplorerData={instanceDir:n1,servers};break}
          }
        }catch(e){}

        fsidSessions.push(cs)
      }
    }catch(e){} // no FSIDs folder — fine

    // Scan lcm-logs/ subfolder
    try{
      const lcmRoot = await dirHandle.getDirectoryHandle('lcm-logs')
      await _hsiScanLcmFolder(lcmRoot, s)
    }catch(e){}

    // Detect & process new dynamic filename format (NN-GroupName--MM-TabName.md)
    if(Object.keys(s.hsiFiles).some(k => /^\d+-[^-].*--\d+-/.test(k))){
      s.hsiDynFormat = true
      for await(const [name, handle] of dirHandle.entries()){
        if(handle.kind !== 'directory') continue
        const tm = name.match(/^(\d+)-(.+?)--(\d+)-(.+)$/)
        if(tm){ s.hsiRootFolders.push({order:parseInt(tm[1]),groupName:tm[2],tabOrder:parseInt(tm[3]),tabName:tm[4],handle,isTabFolder:true,rawName:name}); continue }
        const fm = name.match(/^(\d+)-([^-].*)$/)
        if(fm && !/^(temp|fsids)$/i.test(fm[2]))
          s.hsiRootFolders.push({order:parseInt(fm[1]),folderName:fm[2],handle,isTabFolder:false,rawName:name})
      }
      if(!s.hsiConfigData){
        const cf = s.hsiRootFolders.find(f => !f.isTabFolder && /configuration/i.test(f.folderName))
        if(cf) try{ await _hsiScanConfigFolder(cf.handle, s, dirHandle) }catch(e){}
      }
      if(!s.hsiLcmLogsData){
        const lf = s.hsiRootFolders.find(f => !f.isTabFolder && /lcm/i.test(f.folderName))
        if(lf) try{ await _hsiScanLcmFolder(lf.handle, s) }catch(e){}
      }
      s.hsiDynGroups = _hsiParseDynGroups(s)
    }

    renderNavTree()
    // auto-navigate to first tab
    const firstTab = hsiGetTabList(s)[0]
    if(firstTab) activateHsiTab(sid, firstTab.id, null)
  }catch(err){ if(err.name!=='AbortError') alert('Error loading HSI folder: '+err.message) }
}

function openFolderInExplorer(path){
  if(!path||!window.__TAURI__?.core?.invoke)return
  window.__TAURI__.core.invoke('open_folder',{path}).catch(()=>{})
}

async function reloadHsiSession(sid){
  const s=sess(sid)
  if(!s?.hsiDirHandle) return
  const dirHandle=s.hsiDirHandle
  // Remove session and all child FSIDs
  const toRemove=new Set([sid])
  fsidSessions.filter(x=>x.hsiParentId===sid).forEach(x=>toRemove.add(x.id))
  fsidSessions=fsidSessions.filter(x=>!toRemove.has(x.id))
  activeFsidId=fsidSessions.length?fsidSessions[fsidSessions.length-1].id:null
  ;['panel-topology','panel-versionhistory','panel-configuration','panel-telemetry','panel-nshistory','panel-availability','panel-rtedumps','panel-crashdumps','panel-hosts','panel-traceexplorer','panel-hsi','panel-documents'].forEach(id=>{
    const el=document.getElementById(id);if(el){el.innerHTML='';el.style.display='';el.classList.remove('active')}
  })
  document.getElementById('empty').style.display='none'
  renderNavTree()
  await loadHSIFolder(dirHandle)
}

// Build the ordered tab list for a session
// Resolves .log names to .md if the new HSI format is present
function hsiResolveFile(s, logName){
  const lk = logName.toLowerCase()
  if(s.hsiFiles[lk]) return {handle:s.hsiFiles[lk], resolvedName:logName}
  const mdKey = lk.replace(/\.log$/, '.md')
  if(s.hsiFiles[mdKey]) return {handle:s.hsiFiles[mdKey], resolvedName:logName.replace(/\.log$/i,'.md')}
  return null
}

function hsiGetTabList(s){
  // New dynamic format: NN-GroupName--MM-TabName.md
  if(s.hsiDynFormat && s.hsiDynGroups?.length){
    const tabs = []
    for(const grp of s.hsiDynGroups){
      if(grp.isTopLevel){
        if(grp.type==='dyn-config')
          tabs.push({id:'dynfol-'+grp.name, label:grp.displayName, type:'hsi-config', subfiles:s.hsiConfigData.databases.map(d=>d.name)})
        else if(grp.type==='lcm-logs')
          tabs.push({id:'lcm-logs', label:grp.displayName, type:'lcm-logs'})
        else
          tabs.push({id:'dynfol-'+grp.name, label:grp.displayName, type:'dyn-explorer', handle:grp.handle})
      } else {
        tabs.push({id:'dyngrp-'+grp.name, label:grp.displayName, type:'dyn-group', tabs:grp.tabs})
      }
    }
    return tabs
  }
  const order = [...HSI_ORDER]
  // inject custom config group
  const ccIdx = order.indexOf('GROUP:HANA_Custom_Config')
  const groups = {...HSI_GROUPS_BASE}
  if(s.hsiConfigData) groups['HANA_Custom_Config'] = s.hsiConfigData.databases.map(d=>d.name)
  else if(s.hsiCustomConfig.length) groups['HANA_Custom_Config'] = s.hsiCustomConfig
  else order.splice(ccIdx, 1)

  const tabs = []
  for(const item of order){
    if(item.startsWith('GROUP:')){
      const grpName = item.slice(6)
      if(grpName==='HANA_Custom_Config' && s.hsiConfigData){
        tabs.push({id:'grp-'+grpName, label:grpName, type:'hsi-config', subfiles:s.hsiConfigData.databases.map(d=>d.name)})
      } else {
        const subfiles = (groups[grpName]||[]).filter(f => hsiResolveFile(s, f))
        if(!subfiles.length){
          // backward compat: old HSI merged Initialization+Overview into one file
          if(grpName==='START' && hsiResolveFile(s,'00_initialization_overview.log'))
            tabs.push({id:'file-00_Initialization_Overview.log', label:'START', type:'file', file:hsiResolveFile(s,'00_initialization_overview.log').resolvedName})
          continue
        }
        tabs.push({id:'grp-'+grpName, label:grpName, type:'group', subfiles})
      }
    } else {
      if(!hsiResolveFile(s, item)) continue
      const clean = item.replace(/^[\d]+_/,'').replace(/\.(log|md)$/i,'')
      tabs.push({id:'file-'+item, label:clean, type:'file', file:item})
    }
  }
  if(s.hsiLcmLogsData && s.hsiLcmLogsData.tools.length)
    tabs.push({id:'lcm-logs', label:'LCM Logs', type:'lcm-logs'})
  // Markdown files (md_*) — appended after Warning_Overview
  const mdKeys = Object.keys(s.hsiMdFiles||{}).sort()
  for(const fname of mdKeys){
    tabs.push({id:'md-'+fname, label:fname.replace(/\.[^.]+$/,''), type:'md-file', file:fname})
  }
  return tabs
}

// Build nav group for an HSI session
function _hsiTabIcon(label){
  const l=label.toLowerCase().replace(/_/g,' ')
  if(l==='start'||l.includes('initialization')) return '🚀'
  if(l.includes('os information')||l.includes('host information')) return '🖥️'
  if(l.includes('filesystem')) return '🗂️'
  if(l.includes('volume')) return '💾'
  if(l.includes('network')) return '🌐'
  if(l.includes('users')||l.includes('groups')) return '👥'
  if(l.includes('security')) return '🔒'
  if(l.includes('backup')) return '🔄'
  if(l.includes('cluster')) return '🔗'
  if(l==='hana db'||l==='hana_db') return '🗄️'
  if(l.includes('configuration')||l.includes('config')) return '⚙️'
  if(l.includes('replication')) return '↔️'
  if(l==='sld') return '📡'
  if(l==='sda') return '🔌'
  if(l.includes('warning')) return '⚠️'
  if(l.includes('os messages')||l.includes('messages')) return '💬'
  if(l.includes('lcm')) return '📋'
  if(l.includes('runtime')&&l.includes('dump')) return '💥'
  if(l.includes('log')) return '📂'
  if(l.includes('topology')) return '🗺️'
  if(l.includes('telemetry')) return '📡'
  if(l.includes('nameserver')) return '📈'
  return '📄'
}
function buildHsiNavGroup(s){
  const tabs = hsiGetTabList(s)
  const grp = document.createElement('div')
  grp.className = 'fsid-group open'
  grp.dataset.sid = s.id

  const hdr = document.createElement('div')
  hdr.className = 'fsid-group-header hsi-session-header'
  hdr.innerHTML = `<span class="fsid-group-arrow">▶</span><span class="fsid-group-label" title="${escHtml(s.label)}">&#128202; ${escHtml(s.label)}<span class="fsid-group-subtitle">${escHtml(s.captureInfo)}</span></span>`
  hdr.onclick = () => { grp.classList.toggle('open'); hdr.classList.toggle('active-group', grp.classList.contains('open')) }
  hdr.oncontextmenu = (e) => { e.preventDefault(); showFsidCtxMenu(s.id, e.clientX, e.clientY) }
  grp.appendChild(hdr)

  const children = document.createElement('div')
  children.className = 'fsid-group-children'
  // Find the primary child FSID (SYSTEMDB) for injecting nav shortcuts
  const _hsiChildFsids = fsidSessions.filter(cs => cs.hsiParentId === s.id)
  const _primaryFsid = _hsiChildFsids.find(cs =>
    cs.topoData!=null || 'topology.txt' in (cs.loadedFiles||{})
  ) || _hsiChildFsids[0] || null
  for(const tab of tabs){
    const sub = document.createElement('div')
    sub.className = 'fsid-sub-item'
    sub.dataset.hsiTab = tab.id
    sub.innerHTML = `<span style="font-size:11px;">${_hsiTabIcon(tab.label)}</span>${escHtml(tab.label.replace(/_/g,' '))}`
    const _tabCol=navItemColor(tab.label);if(_tabCol)sub.style.background=_tabCol
    sub.onclick = () => activateHsiTab(s.id, tab.id, null)
    children.appendChild(sub)
    // Async file count badge for dyn-explorer tabs (shows non-rtetemp files)
    if(tab.type==='dyn-explorer' && tab.handle){
      ;(async()=>{
        try{
          let count=0
          for await(const [name,h] of tab.handle.entries())
            if(h.kind==='file' && name.toLowerCase()!=='rtetemp.txt') count++
          if(count>0){
            const badge=document.createElement('span')
            badge.textContent=` (${count})`
            badge.style.cssText='font-size:10px;color:#605E5C;font-weight:400;'
            sub.appendChild(badge)
          }
        }catch(e){}
      })()
    }
    // After HANA DB tab, inject Topology shortcut (VH + Avail appear as HANA DB sub-tabs instead)
    if(_primaryFsid && tab.label.toLowerCase().replace(/_/g,' ')==='hana db'){
      const _makeHsiLink=(icon,label,panel)=>{
        const d=document.createElement('div')
        d.className='fsid-sub-item'
        d.innerHTML=`<span style="font-size:11px;">${icon}</span>${escHtml(label)}`
        const c=navItemColor(label);if(c)d.style.background=c
        d.onclick=()=>activateNavItem(_primaryFsid.id,panel)
        return d
      }
      if(_primaryFsid.topoData!=null||'topology.txt' in (_primaryFsid.loadedFiles||{}))
        children.appendChild(_makeHsiLink('🗺️','Topology','topology'))
    }
  }

  // ── Reports block (between tabs and FSIDs) ───────────────────────────────
  const _isNettest = /nettest/i.test(s.label||'')
  if(!_isNettest){
    const _reports = window._hanaLensSettings?.reports||[]
    const rptSep = document.createElement('div')
    rptSep.style.cssText = 'margin:4px 10px 2px 10px;border-top:1px solid #EDEBE9;font-size:10px;font-weight:600;color:#A19F9D;text-transform:uppercase;letter-spacing:0.5px;padding-top:4px;'
    rptSep.textContent = 'Reports'
    children.appendChild(rptSep)
    if(_reports.filter(r=>r.title).length === 0){
      const ph = document.createElement('div')
      ph.style.cssText = 'padding:3px 14px;font-size:11px;color:#C8C6C4;font-style:italic;'
      ph.textContent = 'No reports defined'
      children.appendChild(ph)
    } else {
      for(const rpt of _reports){
        if(!rpt.title) continue
        const rptItem = document.createElement('div')
        rptItem.className = 'fsid-sub-item'
        rptItem.innerHTML = `<span style="font-size:11px;">📊</span>${escHtml(rpt.title)}`
        rptItem.dataset.rptId = rpt.id
        rptItem.onclick = () => activateHsiReport(s.id, rpt.id)
        children.appendChild(rptItem)
      }
    }
  }
  // ── Documents section ──────────────────────────────────────────────────────
  if(!_isNettest){
    const hsiDocsSep=document.createElement('div')
    hsiDocsSep.style.cssText='margin:4px 10px 2px 10px;border-top:1px solid #EDEBE9;font-size:10px;font-weight:600;color:#A19F9D;text-transform:uppercase;letter-spacing:0.5px;padding-top:4px;'
    hsiDocsSep.textContent='Documents'
    children.appendChild(hsiDocsSep)
    const _hsiDocsNavEl=document.createElement('div')
    _hsiDocsNavEl.className='fsid-sub-item'
    _hsiDocsNavEl.dataset.panel='documents'
    _hsiDocsNavEl.innerHTML='<span style="font-size:13px;">🔗</span>Documents'
    _hsiDocsNavEl.onclick=()=>showDocumentsPanel()
    children.appendChild(_hsiDocsNavEl)
  }
  // ── AI Prompts ─────────────────────────────────────────────────────────────
  const _hsiPmts=(window._hanaLensSettings.aiPrompts||[]).filter(p=>p.title&&(_isNettest?p.nettestOnly:!p.nettestOnly))
  if(_hsiPmts.length){
    const pmtSep=document.createElement('div')
    pmtSep.style.cssText='padding:3px 14px 1px;font-size:10px;font-weight:600;color:#A19F9D;letter-spacing:.05em;text-transform:uppercase;border-top:1px solid #EDEBE9;margin-top:4px;'
    pmtSep.textContent='AI Prompts'
    children.appendChild(pmtSep)
    for(const pmt of _hsiPmts){
      const pmtItem=document.createElement('div')
      pmtItem.className='fsid-sub-item'
      pmtItem.innerHTML=`<span style="font-size:11px;">🤖</span>${escHtml(pmt.title)}`
      pmtItem.onclick=()=>runAiPrompt(s.id,pmt.id)
      children.appendChild(pmtItem)
    }
  }

  // ── Child FSID sessions (from FSIDs/ subfolder) ──────────────────────────
  const childFsids = fsidSessions.filter(cs => cs.hsiParentId === s.id)
    .sort((a,b)=>{const aDb=a.label.toUpperCase()==='SYSTEMDB',bDb=b.label.toUpperCase()==='SYSTEMDB';if(aDb)return -1;if(bDb)return 1;return a.label.localeCompare(b.label)})
  const zipFsids = s.hsiZipFsids || []
  if(childFsids.length || zipFsids.length){
    const sep = document.createElement('div')
    sep.style.cssText = 'margin:4px 10px 2px 10px;border-top:1px solid #EDEBE9;font-size:10px;font-weight:600;color:#A19F9D;text-transform:uppercase;letter-spacing:0.5px;padding-top:4px;'
    sep.textContent = 'FSIDs'
    children.appendChild(sep)
    for(const cs of childFsids){
      // mini accordion for each child FSID
      const childGrp = document.createElement('div')
      childGrp.className = 'fsid-group open'
      childGrp.dataset.sid = cs.id
      childGrp.style.borderBottom = 'none'

      const childHdr = document.createElement('div')
      childHdr.className = 'fsid-group-header'
      childHdr.style.cssText = `border-left-color:${cs.color};padding-left:20px;font-size:11px;`
      childHdr.innerHTML = `<span class="fsid-group-arrow">▶</span><span class="fsid-group-label" title="${escHtml(cs.label)}">📁 ${escHtml(cs.label)}<span class="fsid-group-subtitle">${escHtml(cs.captureInfo)}</span></span>`
      childHdr.onclick = (e) => { e.stopPropagation(); childGrp.classList.toggle('open') }
      childHdr.oncontextmenu = (e) => { e.preventDefault(); e.stopPropagation(); showFsidCtxMenu(cs.id, e.clientX, e.clientY) }
      childGrp.appendChild(childHdr)

      const childChildren = document.createElement('div')
      childChildren.className = 'fsid-group-children'
      // In HSI context: Topology/VersionHistory/Availability shown above in HSI nav;
      // Configuration hidden (HANA Configuration tab in HSI); HOSTS hidden per design.
      const fsidItems = [
        ...(cs.telemetryHandle ? [{icon:'📡', label:'Telemetry Data', panel:'telemetry', disabled:false}] : []),
        ...(cs.nsHistoryHandles?.length ? [{icon:'📈', label:'Nameserver History', panel:'nshistory', disabled:false}] : []),
        {icon:'💥', label:`Runtime Dumps (${cs.rteDumpHandles?.length||0})`, panel:'rtedumps', disabled:false},
        ...(cs.crashDumpHandles?.length?[{icon:'🛑', label:`Crash Dumps (${cs.crashDumpHandles.length})`, panel:'crashdumps', disabled:false}]:[]),
        {icon:'📂', label:'Trace Explorer', panel:'traceexplorer', disabled:false},
      ]
      for(const it of fsidItems){
        const sub = document.createElement('div')
        sub.className = 'fsid-sub-item' + (it.disabled ? ' disabled' : '')
        sub.dataset.panel = it.panel
        sub.style.paddingLeft = '36px'
        sub.innerHTML = `<span style="font-size:12px;">${it.icon}</span>${it.label}`
        const col=navItemColor(it.label);if(col)sub.style.background=col
        if(!it.disabled) sub.onclick = () => activateNavItem(cs.id, it.panel)
        childChildren.appendChild(sub)
      }
      childGrp.appendChild(childChildren)
      children.appendChild(childGrp)
    }
    // ZIP files that still need extraction
    for(const z of zipFsids){
      const zipItem = document.createElement('div')
      zipItem.className = 'fsid-sub-item'
      zipItem.style.paddingLeft = '20px'
      zipItem.innerHTML = `<span style="font-size:12px;">🗜️</span><span style="color:#A19F9D;">${escHtml(z.name)}</span>`
      zipItem.onclick = () => showFsidZipInfo(z.name, s.label, s.id, s.hsiDirHandle?._path)
      children.appendChild(zipItem)
    }
  }

  grp.appendChild(children)
  // Async background scan for WARNING/PASSED counts → updates nav badges
  ;(async()=>{ try{ await _scanAndBadgeHsi(s) }catch(e){} })()
  return grp
}

// Scan all HSI tabs for WARNING/PASSED counts and append nav badges
async function _scanAndBadgeHsi(s){
  async function _readText(handle){ try{ const f=await handle.getFile(); return await f.text() }catch(e){ return '' } }
  function _count(text){ return { w:(text.match(/WARNING:/g)||[]).length, p:(text.match(/PASSED:/g)||[]).length } }

  const counts = {}
  for(const tab of hsiGetTabList(s)){
    let w=0, p=0
    try{
      if(tab.type==='dyn-group' && tab.tabs){
        for(const st of tab.tabs){
          if(st.handle && (st.type==='dyn-perm'||st.type==='dyn-md')){
            const c=_count(await _readText(st.handle)); w+=c.w; p+=c.p
          }
        }
      } else if((tab.type==='dyn-perm'||tab.type==='dyn-md') && tab.handle){
        const c=_count(await _readText(tab.handle)); w=c.w; p=c.p
      } else if(tab.type==='file'){
        const r=hsiResolveFile(s,tab.file)
        if(r?.handle){ const c=_count(await _readText(r.handle)); w=c.w; p=c.p }
      } else if(tab.type==='group' && tab.subfiles){
        for(const sf of tab.subfiles){
          const r=hsiResolveFile(s,sf)
          if(r?.handle){ const c=_count(await _readText(r.handle)); w+=c.w; p+=c.p }
        }
      }
    }catch(e){}
    counts[tab.id]={w,p}
    if(w>0||p>0){
      const el=document.querySelector(`.fsid-group[data-sid="${s.id}"] .fsid-sub-item[data-hsi-tab="${tab.id}"]`)
      if(el){
        if(w>0){ const b=document.createElement('span'); b.className='nav-w-badge'; b.textContent=`⚠${w}`; el.appendChild(b) }
        if(p>0){ const b=document.createElement('span'); b.className='nav-p-badge'; b.textContent=`✓${p}`; el.appendChild(b) }
      }
    }
  }
  window._hsiNavCounts[s.id]=counts
}

// ── Report activation and rendering ──────────────────────────────────────
function activateHsiReport(sid, reportId){
  const s = sess(sid)
  if(!s) return
  const report = (window._hanaLensSettings?.reports||[]).find(r=>r.id===reportId)
  if(!report) return

  document.getElementById('empty').style.display = 'none'
  document.querySelectorAll('.content-panel').forEach(p=>{ p.classList.remove('active'); p.style.display='' })
  const panel = document.getElementById('panel-hsi')
  panel.classList.add('active')
  panel.style.display = 'flex'
  panel.innerHTML = ''

  document.getElementById('navTreeBody').querySelectorAll('.fsid-sub-item').forEach(i=>i.classList.remove('active'))
  const _rptNavEl=document.getElementById('navTreeBody').querySelector(`.fsid-sub-item[data-rpt-id="${reportId}"]`)
  if(_rptNavEl) _rptNavEl.classList.add('active')

  const wrap = document.createElement('div')
  wrap.style.cssText = 'flex:1;overflow-y:auto;padding:14px 18px;'
  panel.appendChild(wrap)
  renderHsiReport(wrap, report, s)
}

async function renderHsiReport(container, report, s){
  container.innerHTML = '<div style="color:#A19F9D;font-size:12px;padding:8px;">Loading…</div>'
  const sections = (report.configSections||[]).map(x=>x.trim().toLowerCase()).filter(Boolean)
  const traceGroups = (report.traceGroups||[]).filter(tg=>tg.filePattern||tg.searches?.length)

  // Parse INI text into sections map: {sectionName: [{key, value}]}
  function parseIniSections(text){
    const map = {}
    let cur = null
    for(const raw of text.split('\n')){
      const line = raw.replace(/\r$/,'').trimEnd()
      const secM = line.match(/^\[(.+)\]$/)
      if(secM){ cur = secM[1].toLowerCase(); map[cur]=[]; continue }
      if(!cur) continue
      const kv = line.match(/^([^=]+?)\s*=\s*(.*)$/)
      if(kv) map[cur].push({key:kv[1].trim(), value:kv[2].trim()})
    }
    return map
  }

  // Convert file pattern (with <host>, <serviceport>, <instance> placeholders and * wildcards) to RegExp
  function patternToRe(pat, host, serviceport){
    const H='\x00H\x00', P='\x00P\x00', W='\x00W\x00', S='\x00S\x00'
    let s = pat.replace(/<host>/gi, H).replace(/<serviceport>/gi, P).replace(/<sqlport>/gi, P).replace(/<[^>]+>/g, W).replace(/\*/g, S)
    s = s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    s = s.replace(/\x00H\x00/g, host.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'))
    s = s.replace(/\x00P\x00/g, serviceport ? String(serviceport) : '\\d+')
    s = s.replace(/\x00W\x00/g, '\\d+')
    s = s.replace(/\x00S\x00/g, '.*')
    try{ return new RegExp('^'+s+'$','i') }catch(e){ return null }
  }

  // Highlight all occurrences of searchFor in a raw line, return HTML
  function hlLine(raw, searchFor){
    const lower = raw.toLowerCase()
    const sfLower = searchFor.toLowerCase()
    let result='', pos=0, idx=lower.indexOf(sfLower)
    while(idx!==-1){
      result+=escHtml(raw.slice(pos,idx))
      result+=`<mark style="background:#FFF4CE;border-radius:1px;">${escHtml(raw.slice(idx,idx+searchFor.length))}</mark>`
      pos=idx+searchFor.length
      idx=lower.indexOf(sfLower,pos)
    }
    return result+escHtml(raw.slice(pos))
  }
  // Multi-term highlight: build sorted hit list, apply marks left to right
  function hlLineMulti(raw, terms){
    const lower = raw.toLowerCase()
    const hits = []
    for(const t of terms){
      const tl=t.toLowerCase(); let i=lower.indexOf(tl)
      while(i!==-1){ hits.push({s:i,e:i+t.length}); i=lower.indexOf(tl,i+1) }
    }
    hits.sort((a,b)=>a.s-b.s)
    let result='', pos=0
    for(const h of hits){
      if(h.s<pos) continue
      result+=escHtml(raw.slice(pos,h.s))
      result+=`<mark style="background:#FFF4CE;border-radius:1px;">${escHtml(raw.slice(h.s,h.e))}</mark>`
      pos=h.e
    }
    return result+escHtml(raw.slice(pos))
  }

  const parts = []
  parts.push(`<div style="font-size:16px;font-weight:700;color:#323130;margin-bottom:2px;">📊 ${escHtml(report.title)}</div>`)
  const subtitles=[]
  if(sections.length) subtitles.push(`Configuration — Sections: ${sections.map(x=>`<code style="background:#F3F2F1;padding:0 4px;border-radius:2px;">${escHtml(x)}</code>`).join(' ')}`)
  if(traceGroups.length) subtitles.push(`Trace Searches: ${traceGroups.length} file group(s)`)
  if(subtitles.length) parts.push(`<div style="font-size:11px;color:#A19F9D;margin-bottom:14px;">${subtitles.join(' &nbsp;|&nbsp; ')}</div>`)

  let configData = s.hsiConfigData

  // Standalone FSID fallback: build synthetic configData from configFileHandles
  if(!configData && s.configDirHandle){
    if(!s._configScanned && !s.configFileHandles?.length){
      await scanConfigDir(s)
      s._configScanned = true
    }
    if(s.configFileHandles?.length){
      configData = {
        databases: [{name: s.label||'FSID', iniHandles: s.configFileHandles.map(fh=>({name:fh.name, handle:fh.handle}))}]
      }
    }
  }

  if(!configData || !configData.databases?.length){
    container.innerHTML = parts.join('')+'<div style="color:#A19F9D;padding:20px;border:1px solid #EDEBE9;border-radius:4px;margin-top:8px;">No configuration data available.</div>'
    return
  }

  // Build DB tab bar
  const dbs = configData.databases // already sorted SYSTEMDB first
  let activeDbIdx = 0

  // Map db.name → child FSID session (for trace searches)
  // For standalone FSIDs (no child FSIDs), fall back to s itself (s.traceExplorerData is the source)
  const _hsiChildFsids = fsidSessions.filter(cs => cs.hsiParentId === s.id)
  function _findChildFsid(dbName){
    const dn = dbName.toLowerCase()
    return _hsiChildFsids.find(cs=>{
      const ln = (cs.loadedFolderName||'').toLowerCase()
      return ln===dn || dn==='db_'+ln || ln===dn.replace(/^db_/,'')
    }) || (_hsiChildFsids.length===1 ? _hsiChildFsids[0] : _hsiChildFsids.length===0 ? s : null)
  }

  async function showDb(dbIdx){
    activeDbIdx = dbIdx
    const db = dbs[dbIdx]
    tabBar.querySelectorAll('button').forEach((b,i)=>b.classList.toggle('active',i===dbIdx))

    rptContent.innerHTML = '<div style="color:#A19F9D;font-size:12px;padding:8px;">Loading…</div>'
    const rowsHtml = []
    _copyConfigParts = []; _copyTraceParts = []
    const isSystemDb = db.name.toLowerCase() === 'systemdb'
               || (!s.hsiConfigData && db.name.toLowerCase().includes('systemdb'))
    const activeTg = traceGroups.filter(tg=>{ const sc=tg.dbScope||'all'; return sc==='all'||(sc==='systemdb'&&isSystemDb)||(sc==='tenant'&&!isSystemDb) })

    // ── Config sections ──
    if(sections.length){
      let anySection = false
      for(const {name, handle, content} of db.iniHandles){
        let text
        try{ text = content!==undefined ? content : await (await handle.getFile()).text() }catch(e){ continue }
        const parsed = parseIniSections(text)
        const matchSections = Object.entries(parsed).filter(([sec])=>sections.includes(sec))
        if(!matchSections.length) continue
        anySection = true
        rowsHtml.push(`<div data-copy-sep data-copy-text="${escHtml(name)}" style="font-size:11px;color:#605E5C;font-weight:600;margin:10px 0 4px;">📄 ${escHtml(name)}</div>`)
        if(_copyConfigParts.length>0) _copyConfigParts.push('')
        _copyConfigParts.push(name)
        for(const [sec, kvs] of matchSections){
          if(!kvs.length) continue
          rowsHtml.push(`<div data-copy-text="${escHtml('['+sec+']')}" style="font-size:12px;font-weight:700;color:#0078D4;background:#EFF6FF;border-left:3px solid #0078D4;padding:3px 8px;margin:6px 0 0;">[${escHtml(sec)}]</div>`)
          _copyConfigParts.push('['+sec+']')
          rowsHtml.push(`<table style="width:100%;table-layout:fixed;border-collapse:collapse;font-size:11px;font-family:Consolas,monospace;margin-bottom:4px;">`)
          for(const {key,value} of kvs){
            rowsHtml.push(`<tr data-copy-text="${escHtml('  '+key.padEnd(42)+'  '+value)}" style="border-bottom:1px solid #F3F2F1;"><td style="width:280px;padding:3px 12px 3px 8px;color:#323130;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(key)}</td><td style="padding:3px 8px;color:#107C10;word-break:break-all;">${escHtml(value)}</td></tr>`)
            _copyConfigParts.push('  '+key.padEnd(42)+'  '+value)
          }
          rowsHtml.push(`</table>`)
        }
      }
      if(!anySection){
        rowsHtml.push(`<div style="font-size:11px;color:#A19F9D;padding:4px 0;">No matching sections (${sections.map(s=>`<code style="background:#F3F2F1;padding:0 3px;border-radius:2px;">${escHtml(s)}</code>`).join(', ')}) found in ${escHtml(db.name)} configuration.</div>`)
      }
    }

    // ── Trace Searches ──
    if(activeTg.length){
      const childFsid = _findChildFsid(db.name)
      const servers = childFsid?.traceExplorerData?.servers || []
      if(servers.length){
        if(rowsHtml.length) rowsHtml.push(`<div style="height:1px;background:#EDEBE9;margin:14px 0 10px;"></div>`)
        rptContent.innerHTML = rowsHtml.join('')
        rowsHtml.length = 0

        const traceWrap = document.createElement('div')
        rptContent.appendChild(traceWrap)

        const traceHdr = document.createElement('div')
        traceHdr.style.cssText = 'font-size:12px;font-weight:700;color:#323130;margin-bottom:6px;'
        traceWrap.appendChild(traceHdr)

        // host tab bar — only shown when >1 server
        const hostTabBar = document.createElement('div')
        hostTabBar.style.cssText = 'display:flex;gap:2px;margin-bottom:8px;flex-wrap:wrap;'
        hostTabBar.dataset.nocopy = 'true'
        if(servers.length > 1) traceWrap.appendChild(hostTabBar)

        // ── Time filter row ──
        const _filterRow = document.createElement('div')
        _filterRow.dataset.nocopy = 'true'
        _filterRow.style.cssText = 'display:flex;align-items:center;gap:6px;padding:4px 0 8px;flex-wrap:wrap;'
        const _filterFromIn = document.createElement('input')
        _filterFromIn.type = 'datetime-local'; _filterFromIn.step = '1'
        _filterFromIn.style.cssText = 'font-size:10px;padding:2px 4px;border:1px solid #C8C6C4;border-radius:2px;color:#323130;'
        const _filterToIn = document.createElement('input')
        _filterToIn.type = 'datetime-local'; _filterToIn.step = '1'
        _filterToIn.style.cssText = 'font-size:10px;padding:2px 4px;border:1px solid #C8C6C4;border-radius:2px;color:#323130;'
        const _filterHint = document.createElement('span')
        _filterHint.style.cssText = 'font-size:10px;color:#A19F9D;'
        _filterHint.textContent = 'start · end of trace · both editable'
        ;[
          Object.assign(document.createElement('span'),{textContent:'⏱ Filter', style:'font-size:11px;font-weight:600;color:#605E5C;flex-shrink:0;'}),
          Object.assign(document.createElement('span'),{textContent:'From', style:'font-size:10px;color:#605E5C;'}),
          _filterFromIn,
          Object.assign(document.createElement('span'),{textContent:'To', style:'font-size:10px;color:#605E5C;'}),
          _filterToIn,
          _filterHint
        ].forEach(el=>_filterRow.appendChild(el))
        traceWrap.appendChild(_filterRow)

        const traceResultArea = document.createElement('div')
        traceWrap.appendChild(traceResultArea)

        let _traceFilterFrom = '', _traceFilterTo = ''
        let _traceRangeMin = null, _traceRangeMax = null
        let _curSrvIdx = 0
        const _traceCache = new Map() // key → {skipped,sizeMB?,lines:[{ts,text}],_fl?}
        const _largeFileCache = new Map() // 'host§filename' → full text (preloaded large files)
        const _preloadedServers = new Set() // srvIdx values already preloaded
        const _applyFilter = ()=>{
          _traceFilterFrom = _filterFromIn.value ? _filterFromIn.value.replace('T',' ') : ''
          _traceFilterTo = _filterToIn.value ? _filterToIn.value.replace('T',' ') : ''
          showHostTraces(_curSrvIdx)
        }
        _filterFromIn.onchange = _applyFilter
        _filterToIn.onchange = _applyFilter

        async function showHostTraces(srvIdx){
          _curSrvIdx = srvIdx
          // Sync filter variables from inputs — setting .value programmatically does not fire onchange,
          // so we must read back the input values here on every entry.
          _traceFilterFrom = _filterFromIn.value ? _filterFromIn.value.replace('T',' ') : ''
          _traceFilterTo   = _filterToIn.value   ? _filterToIn.value.replace('T',' ')   : ''
          if(_copyBtn){_copyBtn.disabled=true;_copyBtn.style.cursor='not-allowed';_copyBtn.style.opacity='0.6';_copyBtn.textContent='⌛ Loading…'}
          hostTabBar.querySelectorAll('button').forEach((b,i)=>b.classList.toggle('active',i===srvIdx))
          const srv = servers[srvIdx]
          const host = srv.name
          // derive serviceport from topology
          const topoHost = s.topoData?.hosts?.find(h=>h.name===host)
          let serviceport = null
          if(topoHost){
            if(isSystemDb){
              // SYSTEMDB: use nameserver service port (database field may be empty in topology)
              serviceport = topoHost.services.find(svc=>svc.name==='nameserver')?.port ?? null
            } else {
              // Tenant: find by database field match, fallback to first indexserver
              const tn = db.name.toLowerCase().replace(/^db_/,'')
              serviceport = (topoHost.services.find(svc=>svc.database.toLowerCase()===tn)
                          || topoHost.services.find(svc=>svc.name==='indexserver'))?.port ?? null
            }
          }
          // Pre-scan: find tenant trace dir (DB_<NAME>/) and infer serviceport from filenames.
          // db.name = folder label for standalone FSIDs (e.g. "fullsysteminfodump_HMP_HBP_c5mihmp1...")
          // so we scan trace/ for the first DB_* subdirectory instead of using db.name directly.
          let _tenantTraceDir = null
          try{
            const _infBase = await srv.handle.getDirectoryHandle('trace')
            if(!isSystemDb){
              for await(const[_n,_h] of _infBase.entries()){
                if(_h.kind==='directory' && _n.toUpperCase().startsWith('DB_')){
                  _tenantTraceDir = await _infBase.getDirectoryHandle(_n); break
                }
              }
            }
            if(!serviceport){
              const _svcName = isSystemDb ? 'nameserver' : 'indexserver'
              const _hEsc = host.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
              const _portRe = new RegExp('^'+_svcName+'_'+_hEsc+'\\.(\\d{5})\\.','i')
              const _scanDir = _tenantTraceDir || _infBase
              for await(const[_fn] of _scanDir.entries()){
                const _m = _fn.match(_portRe)
                if(_m){ serviceport = parseInt(_m[1]); break }
              }
            }
          }catch(e){}
          const svcPortLabel = serviceport ? ` · service port: <code style="background:#EFF6FF;padding:0 4px;border-radius:2px;color:#0078D4;font-size:10px;">${serviceport}</code>` : ''
          traceHdr.innerHTML = `🔍 Trace Searches <span style="font-weight:400;font-size:11px;color:#A19F9D;">host: ${escHtml(host)}${svcPortLabel}</span>`
          traceResultArea.innerHTML = ''
          _copyTraceParts = []
          let _needsClearOnFirstAppend = false

          // ── Auto-preload large files once per server ──────────────────────
          if(!_preloadedServers.has(srvIdx)){
            _preloadedServers.add(srvIdx)
            const _maxB=(window._hanaLensSettings?.rteDumpMaxMB||100)*1024*1024
            const _toLoad=[]
            for(const _tg of activeTg){
              if(!_tg.filePattern) continue
              let _td=null
              try{ const _bt=await srv.handle.getDirectoryHandle('trace'); _td=isSystemDb?_bt:(_tenantTraceDir||_bt) }catch(e){ continue }
              const _tf2=[];try{ for await(const[_fn,_fh] of _td.entries()){ if(_fh.kind==='file')_tf2.push({name:_fn,handle:_fh}) }}catch(e){ continue }
              const _pats2=_tg.filePattern.split(';').map(p=>p.trim()).filter(Boolean)
              const _excs2=(_tg.exclude||'').split(';').map(p=>p.trim().toLowerCase()).filter(Boolean)
              for(const _ff of _tf2){
                if(/^(.+)\.(\d{3,})\.(trc|csv)$/i.test(_ff.name)) continue
                if(!_pats2.some(p=>{ const re=patternToRe(p,host,serviceport); return re&&re.test(_ff.name) })) continue
                if(_excs2.some(ex=>_ff.name.toLowerCase().includes(ex))) continue
                const _lk=host+'§'+_ff.name
                if(_largeFileCache.has(_lk)||_toLoad.some(x=>x.lk===_lk)) continue
                try{ const _fo=await _ff.handle.getFile(); if(_fo.size>_maxB) _toLoad.push({name:_ff.name,handle:_ff.handle,sizeMB:Math.round(_fo.size/1024/1024),lk:_lk}) }catch(e){}
              }
            }
            if(_toLoad.length){
              // Loading banner at top (prominent), keywords preview below (dimmed context)
              let _prev=''
              for(const _tg2 of activeTg){
                if(!_tg2.filePattern) continue
                _prev+=`<div style="font-size:11px;font-weight:600;color:#605E5C;font-family:Consolas,monospace;padding:4px 0 2px;">📁 ${escHtml(_tg2.filePattern)}</div>`
                for(const _sr2 of (_tg2.searches||[])){
                  if(!_sr2.searchFor) continue
                  const _t2=_sr2.searchFor.split(';').map(t=>t.trim()).filter(Boolean)
                  _prev+=`<div style="padding:2px 0 2px 14px;"><span style="font-size:11px;font-weight:700;color:#0078D4;">🔍 ${escHtml(_sr2.title||_sr2.searchFor)}</span>  <span style="font-size:10px;color:#A19F9D;margin-left:4px;">searching for: ${_t2.map(t=>`<code style="background:#F3F2F1;padding:0 3px;border-radius:2px;">${escHtml(t)}</code>`).join(' <span style="color:#C8C6C4;">OR</span> ')}</span></div>`
                }
              }
              traceResultArea.innerHTML=`<div data-loading-banner style="background:#EFF6FF;border:1px solid #C7D7FC;border-radius:4px;padding:10px 14px;margin-bottom:10px;"><div data-loading-msg style="font-size:13px;font-weight:600;color:#1E40AF;">⏳ Preparing…</div><div style="font-size:10px;color:#6B7280;margin-top:3px;">${_toLoad.map(x=>escHtml(x.name)+' ('+x.sizeMB+' MB)').join(' · ')}</div></div><div style="border:1px solid #EDEBE9;border-radius:3px;padding:8px 12px;line-height:1.7;opacity:0.5;">${_prev}</div>`
              for(const {handle,lk,name,sizeMB} of _toLoad){
                const _lm=traceResultArea.querySelector('[data-loading-msg]')
                if(_lm) _lm.innerHTML=`⏳ Loading <b>${escHtml(name)}</b> (${sizeMB} MB)…`
                try{ const _fo=await handle.getFile(); _largeFileCache.set(lk,(await _fo.text())||'') }catch(e){ _largeFileCache.set(lk,'') }
              }
              // Don't clear — keep visible ("Searching…") until first real result replaces it
              const _lm=traceResultArea.querySelector('[data-loading-msg]')
              if(_lm) _lm.innerHTML='⏳ Searching…'
              _needsClearOnFirstAppend=true
            }
          }

          for(const tg of activeTg){
            if(!tg.filePattern) continue
            let traceDir = null
            try{
              const baseTrace = await srv.handle.getDirectoryHandle('trace')
              if(!isSystemDb){
                // Use cached DB_<NAME>/ dir from pre-scan (avoids re-scanning with wrong db.name)
                traceDir = _tenantTraceDir || baseTrace
              } else {
                traceDir = baseTrace
              }
            }catch(e){ continue }
            const traceFiles = []
            try{ for await(const[fn,fh] of traceDir.entries()){ if(fh.kind==='file') traceFiles.push({name:fn,handle:fh}) } }catch(e){ continue }
            const pats = tg.filePattern.split(';').map(p=>p.trim()).filter(Boolean)
            const excTerms = (tg.exclude||'').split(';').map(p=>p.trim().toLowerCase()).filter(Boolean)
            const matched = traceFiles.filter(f=>{
              if(!pats.some(p=>{ const re=patternToRe(p,host,serviceport); return re&&re.test(f.name) })) return false
              if(excTerms.some(ex=>f.name.toLowerCase().includes(ex))) return false
              return true
            })
            const splitPat=/^(.+)\.(\d{3,})\.(trc|csv)$/i
            const splitGroups=new Map()
            const groupedFiles=[]
            for(const f of matched){
              const m=f.name.match(splitPat)
              if(!m){groupedFiles.push(f);continue}
              const key=m[1]+'.'+m[3].toLowerCase()
              if(!splitGroups.has(key))splitGroups.set(key,{name:key,parts:[],isGroup:true})
              splitGroups.get(key).parts.push(f)
            }
            for(const g of splitGroups.values()){
              if(g.parts.length<2)groupedFiles.push(g.parts[0]); else groupedFiles.push(g)
            }

            const grpDiv = document.createElement('div')
            grpDiv.style.cssText = 'border:1px solid #EDEBE9;border-radius:3px;padding:8px 10px;margin-bottom:10px;'
            grpDiv.dataset.rptGroup = 'true'
            grpDiv.dataset.copySep = 'true'
            const _grpHdrCopy = 'File: '+tg.filePattern+(excTerms.length ? '  excl: '+excTerms.join(' ; ') : '')
            _copyTraceParts.push(''); _copyTraceParts.push(_grpHdrCopy)
            grpDiv.innerHTML = `<div data-copy-text="${escHtml(_grpHdrCopy)}" style="font-size:11px;color:#605E5C;font-weight:600;margin-bottom:4px;font-family:Consolas,monospace;">📁 ${escHtml(tg.filePattern)}${excTerms.length?` <span style="font-weight:400;color:#A19F9D;">excl: ${excTerms.map(e=>`<code style="background:#F3F2F1;padding:0 3px;border-radius:2px;">${escHtml(e)}</code>`).join(' ')}</span>`:''}</div>`
            if(!groupedFiles.length){
              grpDiv.innerHTML += `<div data-copy-text="${escHtml('No matching trace files found for host '+host+'.')}" style="font-size:11px;color:#A19F9D;padding:2px 0;">No matching trace files found for host <b>${escHtml(host)}</b>.</div>`
              _copyTraceParts.push('  No matching trace files found for host '+host+'.')
              if(_needsClearOnFirstAppend){ traceResultArea.innerHTML=''; _needsClearOnFirstAppend=false }
              traceResultArea.appendChild(grpDiv)
              continue
            }
            // Expand groups into individual file names for display
            const _displayFiles=[]
            for(const f of groupedFiles){ if(f.isGroup) for(const p of f.parts) _displayFiles.push(p.name); else _displayFiles.push(f.name) }
            const _fileListCopy = _displayFiles.join(', ')
            _copyTraceParts.push('  '+_fileListCopy)
            grpDiv.innerHTML += `<div data-copy-text="${escHtml(_fileListCopy)}" style="font-size:10px;color:#A19F9D;margin-bottom:6px;">${_displayFiles.map(n=>`<span style="background:#F3F2F1;padding:0 4px;border-radius:2px;margin-right:3px;">${escHtml(n)}</span>`).join('')}</div>`
            if(_needsClearOnFirstAppend){ traceResultArea.innerHTML=''; _needsClearOnFirstAppend=false }
            traceResultArea.appendChild(grpDiv)

            for(const sr of (tg.searches||[])){
              if(!sr.searchFor) continue
              const srTerms = sr.searchFor.split(';').map(t=>t.trim()).filter(Boolean)
              const srDiv = document.createElement('div')
              srDiv.style.cssText = 'margin-bottom:8px;'
              srDiv.dataset.copySep = 'true'
              srDiv.innerHTML = `<div data-copy-text="${escHtml(sr.title||sr.searchFor)}" style="font-size:11px;font-weight:700;color:#0078D4;margin-bottom:3px;">🔍 ${escHtml(sr.title||sr.searchFor)}</div>`
              srDiv.innerHTML += `<div data-copy-text="${escHtml('searching for: '+srTerms.join(' OR '))}" style="font-size:10px;color:#A19F9D;margin-bottom:3px;">searching for: ${srTerms.map(t=>`<code style="background:#F3F2F1;padding:0 4px;border-radius:2px;">${escHtml(t)}</code>`).join(' <span style="color:#C8C6C4;">OR</span> ')}</div>`
              _copyTraceParts.push(''); _copyTraceParts.push(sr.title||sr.searchFor); _copyTraceParts.push('searching for: '+srTerms.join(' OR '))
              const resultDiv = document.createElement('div')
              resultDiv.style.cssText = 'color:#A19F9D;font-size:11px;'
              resultDiv.textContent = 'Searching…'
              srDiv.appendChild(resultDiv)
              grpDiv.appendChild(srDiv)
              await (async()=>{
                const allLines = []
                const MAX_FILE_BYTES = (window._hanaLensSettings?.rteDumpMaxMB||100)*1024*1024
                const srTermsLower = srTerms.map(t=>t.toLowerCase())
                for(const f of groupedFiles){
                  const filesToRead = f.isGroup ? f.parts : [f]
                  const combinedHits = []
                  const skippedParts = []
                  const _TS_RE = /(?:^\[.*?\] |^)(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})/
                  for(const part of filesToRead){
                    const _limitKey = f.isGroup ? 'group' : (window._hanaLensSettings?.rteDumpMaxMB||100)
                    const _ck = (tg.filePattern||'')+'§'+(sr.searchFor||'')+'§'+part.name+'§'+_limitKey
                    let _pd = _traceCache.get(_ck)
                    if(!_pd){
                      try{
                        const fileObj = await part.handle.getFile()
                        const _lk=host+'§'+part.name
                        const _plTxt=!f.isGroup?_largeFileCache.get(_lk):undefined
                        if(!f.isGroup && fileObj.size > MAX_FILE_BYTES && _plTxt===undefined){
                          _pd = {skipped:true, sizeMB:Math.round(fileObj.size/1024/1024)}
                        } else {
                          // Use fileObj.text() → read_text_file → sendJson (fixed-length) instead of
                          // slice/read_file_range → streamTextResponse (chunked) which returns empty
                          // body for sequential requests.
                          const fullText = _plTxt!==undefined ? _plTxt : (await fileObj.text() || '')
                          // Yield one frame before tight loop on large pre-loaded files so browser can repaint
                          if(_plTxt!==undefined) await new Promise(r=>setTimeout(r,0))
                          const _raw=[]
                          for(const l of fullText.split('\n')){const ll=l.toLowerCase();if(srTermsLower.some(t=>ll.includes(t)))_raw.push(l)}
                          _pd = {skipped:false, lines:_raw.map(l=>{ const m=l.match(_TS_RE); return {ts:m?m[1]+' '+m[2]:null,text:l} }),_fl:_plTxt!==undefined}
                        }
                        _traceCache.set(_ck, _pd)
                      }catch(e){ continue }
                    }
                    if(_pd.skipped){ skippedParts.push({part, sizeMB:_pd.sizeMB}); continue }
                    // Update auto-detected time range — skip pre-loaded large files to avoid
                    // back-dating the range to historical entries (e.g. backup.log from 2023)
                    if(!_pd._fl){
                      for(const {ts} of _pd.lines){
                        if(ts){
                          if(!_traceRangeMin||ts<_traceRangeMin) _traceRangeMin=ts
                          if(!_traceRangeMax||ts>_traceRangeMax) _traceRangeMax=ts
                        }
                      }
                    }
                    if(_traceRangeMin && !_filterFromIn.value) _filterFromIn.value = _traceRangeMin.replace(' ','T')
                    if(_traceRangeMax && !_filterToIn.value) _filterToIn.value = _traceRangeMax.replace(' ','T')
                    // Apply time filter
                    _pd.lines.filter(({ts})=>{
                      if(!ts) return true
                      if(_traceFilterFrom && ts<_traceFilterFrom) return false
                      if(_traceFilterTo && ts>_traceFilterTo) return false
                      return true
                    }).forEach(({text})=>combinedHits.push({text,handle:part.handle,name:part.name}))
                  }
                  if(combinedHits.length){
                    _copyTraceParts.push('  '+f.name+' — '+combinedHits.length+' match'+(combinedHits.length===1?'':'es'))
                    for(const h of combinedHits) _copyTraceParts.push(h.text)
                    const _hk='_rth'+Math.random().toString(36).slice(2,8)
                    if(!window._rptTraceHandles)window._rptTraceHandles={}
                    window._rptTraceHandles[_hk]={sid:childFsid?.id,srvIdx,srTerms,hits:combinedHits}
                    allLines.push(`<div data-copy-text="${escHtml('  '+f.name+' — '+combinedHits.length+' match'+(combinedHits.length===1?'':'es'))}" style="font-size:10px;color:#605E5C;font-weight:600;margin:4px 0 2px;">📄 ${escHtml(f.name)} — ${combinedHits.length} match${combinedHits.length===1?'':'es'}</div>`)
                    allLines.push(`<div data-nocopy="true" title="Right-click a line to open in Trace Explorer" style="font-family:Consolas,monospace;font-size:10px;background:#F3F2F1;border-radius:2px;padding:4px 8px;white-space:pre-wrap;word-break:break-all;max-height:300px;overflow-y:auto;">${combinedHits.map((h,i)=>`<span style="display:block;cursor:context-menu;border-radius:1px;" onmouseenter="this.style.background='rgba(0,120,212,0.1)'" onmouseleave="this.style.background=''" oncontextmenu="event.preventDefault();_showRptTraceCtx(event,'${_hk}',${i})">${hlLineMulti(h.text,srTerms)}</span>`).join('')}</div>`)
                  }
                  for(const {part, sizeMB} of skippedParts){
                    _copyTraceParts.push(`  ⚠ ${part.name} skipped (${sizeMB} MB > ${window._hanaLensSettings?.rteDumpMaxMB||100} MB trace & dump limit)`)
                    const ocKey = `_oc_${Math.random().toString(36).slice(2)}`
                    if(!window._hlOvercomeHandlers) window._hlOvercomeHandlers = {}
                    window._hlOvercomeHandlers[ocKey] = async () => {
                      const wrapEl = document.getElementById(ocKey)
                      if(!wrapEl) return
                      const ok = window.confirm(`${part.name} is ${sizeMB} MB.\nProcessing large files may take longer.\n\nContinue?`)
                      if(!ok) return
                      wrapEl.innerHTML = '<span style="color:#A19F9D;font-size:10px;">Processing…</span>'
                      try{
                        const fObj2 = await part.handle.getFile()
                        const txt2 = await fObj2.text()
                        const _TS_RE2=/(?:^\[.*?\] |^)(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})/
                        const hits2 = txt2.split('\n').filter(l=>{
                          const ll=l.toLowerCase()
                          if(!srTermsLower.some(t=>ll.includes(t)))return false
                          if(_traceFilterFrom||_traceFilterTo){const m=l.match(_TS_RE2);const ts=m?m[1]+' '+m[2]:null;if(ts){if(_traceFilterFrom&&ts<_traceFilterFrom)return false;if(_traceFilterTo&&ts>_traceFilterTo)return false}}
                          return true
                        })
                        if(hits2.length){
                          wrapEl.style.cssText = 'padding:2px 0;'
                          wrapEl.innerHTML = `<div style="font-size:10px;color:#605E5C;font-weight:600;margin:4px 0 2px;">📄 ${escHtml(part.name)} — ${hits2.length} match${hits2.length===1?'':'es'}</div><div style="font-family:Consolas,monospace;font-size:10px;background:#F3F2F1;border-radius:2px;padding:4px 8px;white-space:pre-wrap;word-break:break-all;max-height:300px;overflow-y:auto;">${hits2.map(l=>hlLineMulti(l,srTerms)).join('\n')}</div>`
                        }else{
                          wrapEl.innerHTML = `<span style="color:#A19F9D;font-size:10px;">📄 ${escHtml(part.name)} — No matches found.</span>`
                        }
                      }catch(e){ wrapEl.innerHTML = `<span style="color:#A4262C;font-size:10px;">Error reading ${escHtml(part.name)}</span>` }
                    }
                    allLines.push(`<div id="${ocKey}" style="display:flex;align-items:center;gap:6px;font-size:10px;color:#A19F9D;padding:2px 0;flex-wrap:wrap;">⚠ <b>${escHtml(part.name)}</b> skipped (${sizeMB} MB > ${window._hanaLensSettings?.rteDumpMaxMB||100} MB limit) <button onclick="window._hlOvercomeHandlers['${ocKey}']()" style="font-size:10px;padding:1px 8px;background:transparent;border:1px solid #C8C6C4;border-radius:2px;cursor:pointer;color:#605E5C;line-height:1.5;">Overcome limit</button></div>`)
                  }
                }
                if(!allLines.length) _copyTraceParts.push('  No matches found.')
                resultDiv.innerHTML = allLines.length ? allLines.join('') : `<span data-copy-text="  No matches found." style="color:#A19F9D;">No matches found.</span>`
              })()
            }
          }
          if(_copyBtn){_copyBtn.disabled=false;_copyBtn.style.cursor='pointer';_copyBtn.style.opacity='';_copyBtn.textContent='📋 Copy'}
        }

        servers.forEach((srv, i) => {
          const b = document.createElement('button')
          b.className = 'hsi-subtab-btn' + (i===0?' active':'')
          b.style.cssText += 'font-size:11px;padding:2px 10px;height:24px;'
          b.textContent = srv.name
          b.onclick = () => showHostTraces(i)
          hostTabBar.appendChild(b)
        })
        const _inputsWereEmpty = !_filterFromIn.value && !_filterToIn.value
        await showHostTraces(0)
        // If the inputs were empty on first call, auto-range detection may have populated them.
        // Run a second pass so the detected range is actually applied as a filter.
        if(_inputsWereEmpty && (_filterFromIn.value || _filterToIn.value)) await showHostTraces(0)
      } else {
        const noTrace = document.createElement('div')
        noTrace.style.cssText = 'color:#A19F9D;font-size:11px;padding:8px;border:1px solid #EDEBE9;border-radius:3px;margin-top:8px;'
        noTrace.textContent = `Trace Searches: no trace data available for ${db.name} (FSID not loaded or no HDB directory found).`
        rptContent.appendChild(noTrace)
      }
    }

    if(!activeTg.length){
      rptContent.innerHTML = rowsHtml.length ? rowsHtml.join('') : '<div style="color:#A19F9D;padding:12px;">No matching sections found in this database.</div>'
    } else if(rowsHtml.length){
      rptContent.insertAdjacentHTML('afterbegin', rowsHtml.join(''))
    }
  }

  container.innerHTML = parts.join('')
  // ── Copy button ───────────────────────────────────────────────────────────
  let _copyBtn = null
  let _copyConfigParts = [], _copyTraceParts = []
  const _titleDiv = container.firstElementChild
  if(_titleDiv){
    _titleDiv.dataset.nocopy='true'
    _titleDiv.style.display='flex';_titleDiv.style.alignItems='center';_titleDiv.style.justifyContent='space-between'
    _copyBtn=document.createElement('button')
    _copyBtn.textContent='⌛ Loading…'
    _copyBtn.disabled=true
    _copyBtn.style.cssText='height:24px;padding:0 10px;background:#F3F2F1;border:1px solid #C8C6C4;border-radius:2px;font-size:11px;cursor:not-allowed;font-family:inherit;flex-shrink:0;opacity:0.6;'
    _copyBtn.onclick=()=>{
      const text=`=== ${report.title} ===\nDB: ${dbs[activeDbIdx]?.name||''}\n\n`+[..._copyConfigParts,..._copyTraceParts].join('\n')
      navigator.clipboard.writeText(text).catch(()=>{
        const ta=document.createElement('textarea');ta.value=text;document.body.appendChild(ta);ta.select()
        try{document.execCommand('copy')}catch(e){}
        ta.remove()
      })
      _copyBtn.textContent='✓ Copied';setTimeout(()=>{_copyBtn.textContent='📋 Copy'},2000)
    }
    _titleDiv.appendChild(_copyBtn)
  }

  const tabBar = document.createElement('div')
  tabBar.style.cssText = 'display:flex;gap:2px;border-bottom:1px solid #EDEBE9;margin-bottom:10px;'
  tabBar.dataset.nocopy = 'true'
  dbs.forEach((db,i)=>{
    const b = document.createElement('button')
    b.className = 'hsi-subtab-btn'+(i===0?' active':'')
    b.textContent = db.name
    b.onclick = ()=>showDb(i)
    tabBar.appendChild(b)
  })
  container.appendChild(tabBar)

  const rptContent = document.createElement('div')
  container.appendChild(rptContent)

  await showDb(0)
}

// Render availability content inside the HANA DB sub-tab panel
async function _renderHanaDbAvailability(contentArea, pFsid, subTabId, sid, tabId){
  const avail=pFsid.availabilityHandles||[]
  if(!avail.length){ contentArea.innerHTML='<div class="not-found-msg">⚠️ No availability data found.</div>'; return }
  const hostIdx=Math.max(0,parseInt(subTabId?.split('-')[2]||'0')||0)
  // Multi-host tab bar
  if(avail.length>1){
    const hBar=document.createElement('div')
    hBar.style.cssText='display:flex;gap:2px;padding:4px 8px;border-bottom:1px solid #EDEBE9;background:#F8F8F7;flex-wrap:wrap;'
    avail.forEach(({hostName},i)=>{
      const b=document.createElement('button')
      b.className='hsi-subtab-btn'+(i===hostIdx?' active':'')
      b.style.fontSize='11px'
      b.textContent=hostName
      b.onclick=()=>activateHsiTab(sid,tabId,`__availability-${i}`)
      hBar.appendChild(b)
    })
    contentArea.appendChild(hBar)
  }
  const {hostName,handle}=avail[hostIdx]||avail[0]
  contentArea.insertAdjacentHTML('beforeend','<div style="color:#A19F9D;font-size:12px;padding:8px;">Loading…</div>')
  try{
    const f=await handle.getFile()
    const inner=document.createElement('div')
    inner.innerHTML=renderAvailability(await f.text(),hostName,handle.name)
    // remove loading indicator then append content
    const loading=contentArea.querySelector(':scope>div:last-child')
    if(loading&&loading.style.color==='rgb(161, 159, 157)')loading.remove()
    contentArea.appendChild(inner)
    const tbody=inner.querySelector('tbody')
    if(tbody){let ri=0;for(const tr of tbody.children){tr._rowIdx=ri;tr._origLine=tr.dataset.origLine||'';ri++};_attachCtrlRowSelect(tbody,el=>el._origLine||'')}
  }catch(e){
    contentArea.innerHTML+='<div class="not-found-msg">⚠️ '+escHtml(String(e?.message||e))+'</div>'
  }
}

// Activate an HSI tab (and optional subtab)
async function activateHsiTab(sid, tabId, subTabFile){
  activeFsidId = sid
  if(typeof _gsSetPlaceholder==='function') _gsSetPlaceholder()
  activePanel = 'hsi'
  const _s = sess(sid)
  if(_s){ _s._hsiLastTabId = tabId; _s._hsiLastSubTabId = subTabFile }

  // Highlight nav item
  document.getElementById('navTreeBody').querySelectorAll('.fsid-sub-item').forEach(i=>i.classList.remove('active'))
  const grp = document.getElementById('navTreeBody').querySelector(`.fsid-group[data-sid="${sid}"]`)
  if(grp){
    const sub = grp.querySelector(`[data-hsi-tab="${tabId}"]`)
    if(sub){ sub.classList.add('active'); sub.style.borderLeftColor = fsidSessions.find(s=>s.id===sid)?.color||'#107C10' }
    if(!grp.classList.contains('open')) grp.classList.add('open')
  }

  // Show HSI panel, hide others
  document.getElementById('empty').style.display = 'none'
  document.querySelectorAll('.content-panel').forEach(p=>{
    p.classList.remove('active')
    p.style.display = ''
  })
  const panel = document.getElementById('panel-hsi')
  panel.classList.add('active')
  panel.style.display = 'flex'

  const s = sess(sid)
  if(!s) return
  const tabs = hsiGetTabList(s)
  const tab = tabs.find(t=>t.id===tabId)
  if(!tab) return

  panel.innerHTML = ''

  // ── LCM Logs panel ────────────────────────────────────────────────────────
  if(tab.type==='lcm-logs'){
    lcmRenderPanel(panel, s, sid, tabId, subTabFile)
    return
  }

  // ── Folder explorer (new dynamic format) ─────────────────────────────────
  if(tab.type==='dyn-explorer'){
    hsiRenderExplorer(panel, s, tab)
    return
  }

  // ── Dynamic group (NN-Group--MM-Tab format) ───────────────────────────────
  if(tab.type==='dyn-group'){
    const isHanaDb = tab.label.toLowerCase().replace(/_/g,' ')==='hana db'
    const _childFsids = isHanaDb ? fsidSessions.filter(cs=>cs.hsiParentId===sid) : []
    const _pFsid = isHanaDb ? {
      versionHistoryHandle: (_childFsids.find(cs=>cs.versionHistoryHandle)||{}).versionHistoryHandle||null,
      availabilityHandles: _childFsids.flatMap(cs=>cs.availabilityHandles||[])
    } : null
    // Resolve active regular sub-tab (ignore special __ ids for tab.tabs lookup)
    const isSpecial = typeof subTabFile==='string' && subTabFile.startsWith('__')
    const activeTab = (!isSpecial && tab.tabs.find(t=>t.id===subTabFile)) || tab.tabs[0]
    const stBar = document.createElement('div')
    stBar.className = 'hsi-subtab-bar'
    tab.tabs.forEach(dt => {
      const btn = document.createElement('button')
      btn.className = 'hsi-subtab-btn' + (!isSpecial && dt.id===activeTab?.id ? ' active' : '')
      btn.textContent = dt.label
      btn.onclick = () => activateHsiTab(sid, tabId, dt.id)
      stBar.appendChild(btn)
    })
    // HANA DB group: inject Version History + Availability as extra sub-tabs
    if(isHanaDb && _pFsid){
      if(_pFsid.versionHistoryHandle){
        const btn=document.createElement('button')
        btn.className='hsi-subtab-btn'+(subTabFile==='__versionhistory'?' active':'')
        btn.textContent='📋 Version History'
        btn.onclick=()=>activateHsiTab(sid,tabId,'__versionhistory')
        stBar.appendChild(btn)
      }
      if(_pFsid.availabilityHandles?.length){
        const btn=document.createElement('button')
        btn.className='hsi-subtab-btn'+(subTabFile?.startsWith('__availability')?' active':'')
        btn.textContent='🟢 Availability'
        btn.onclick=()=>activateHsiTab(sid,tabId,'__availability-0')
        stBar.appendChild(btn)
      }
    }
    panel.appendChild(stBar)
    const contentArea = document.createElement('div')
    contentArea.className = 'hsi-content-area'
    panel.appendChild(contentArea)
    // Special HANA DB sub-tabs
    if(isHanaDb && subTabFile==='__versionhistory' && _pFsid?.versionHistoryHandle){
      try{
        const file=await _pFsid.versionHistoryHandle.getFile()
        contentArea.innerHTML=renderVersionHistory(await file.text())
      }catch(e){ contentArea.innerHTML=`<div class="not-found-msg">⚠️ Error loading version history: ${escHtml(String(e?.message||e))}</div>` }
    } else if(isHanaDb && subTabFile?.startsWith('__availability') && _pFsid?.availabilityHandles?.length){
      await _renderHanaDbAvailability(contentArea,_pFsid,subTabFile,sid,tabId)
    } else {
      await _hsiRenderDynTab(contentArea, activeTab, s)
    }
    return
  }

  // ── File type: HANA_DB.log — add VH + Availability as extra sub-tabs ───────
  if(tab.type==='file' && tab.file==='HANA_DB.log'){
    const _childFsids2=fsidSessions.filter(cs=>cs.hsiParentId===sid)
    const _pFsid2=_childFsids2.length ? {
      versionHistoryHandle: (_childFsids2.find(cs=>cs.versionHistoryHandle)||{}).versionHistoryHandle||null,
      availabilityHandles: _childFsids2.flatMap(cs=>cs.availabilityHandles||[])
    } : null
    if(_pFsid2 && (_pFsid2.versionHistoryHandle || _pFsid2.availabilityHandles?.length)){
      const stBar2=document.createElement('div'); stBar2.className='hsi-subtab-bar'
      const mkTabBtn=(label,subId)=>{
        const b=document.createElement('button')
        const active=subId==='__hanadb' ? (!subTabFile||subTabFile==='__hanadb') : subTabFile===subId||subTabFile?.startsWith(subId.replace(/-0$/,''))
        b.className='hsi-subtab-btn'+(active?' active':'')
        b.textContent=label; b.onclick=()=>activateHsiTab(sid,tabId,subId); return b
      }
      stBar2.appendChild(mkTabBtn('HANA DB','__hanadb'))
      if(_pFsid2.versionHistoryHandle) stBar2.appendChild(mkTabBtn('📋 Version History','__versionhistory'))
      if(_pFsid2.availabilityHandles?.length) stBar2.appendChild(mkTabBtn('🟢 Availability','__availability-0'))
      panel.appendChild(stBar2)
      const ca2=document.createElement('div'); ca2.className='hsi-content-area'; panel.appendChild(ca2)
      if(subTabFile==='__versionhistory'&&_pFsid2.versionHistoryHandle){
        try{ const f=await _pFsid2.versionHistoryHandle.getFile(); ca2.innerHTML=renderVersionHistory(await f.text()) }
        catch(e){ ca2.innerHTML=`<div class="not-found-msg">⚠️ ${escHtml(String(e?.message||e))}</div>` }
      } else if(subTabFile?.startsWith('__availability')&&_pFsid2.availabilityHandles?.length){
        await _renderHanaDbAvailability(ca2,_pFsid2,subTabFile,sid,tabId)
      } else {
        const res=hsiResolveFile(s,'HANA_DB.log')
        if(res){ ca2.innerHTML='<div style="color:#A19F9D;font-size:12px;padding:8px;">Loading…</div>'; const f=await res.handle.getFile(); ca2.innerHTML=renderHsiFile(await f.text(),res.resolvedName) }
        else ca2.innerHTML='<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>HANA_DB.log not found.</span></div>'
      }
      return
    }
  }

  // ── Subtab bar (for groups and hsi-config) ───────────────────────────────
  let activeSubFile = subTabFile
  if(tab.type==='group' || tab.type==='hsi-config'){
    const stBar = document.createElement('div')
    stBar.className = 'hsi-subtab-bar'
    if(!activeSubFile) activeSubFile = tab.subfiles[0]
    tab.subfiles.forEach(sf=>{
      const clean = tab.type==='hsi-config' ? sf : sf.replace(/^[\d]+_/,'').replace(/\.(log|md)$/i,'')
      const btn = document.createElement('button')
      btn.className = 'hsi-subtab-btn' + (sf===activeSubFile ? ' active' : '')
      btn.textContent = clean
      btn.onclick = () => activateHsiTab(sid, tabId, sf)
      stBar.appendChild(btn)
    })
    // HANA_DB group (static format): inject Version History + Availability
    if(tab.type==='group' && tab.label==='HANA_DB'){
      const _childFsids3=fsidSessions.filter(cs=>cs.hsiParentId===sid)
      const _pFsid3=_childFsids3.length ? {
        versionHistoryHandle: (_childFsids3.find(cs=>cs.versionHistoryHandle)||{}).versionHistoryHandle||null,
        availabilityHandles: _childFsids3.flatMap(cs=>cs.availabilityHandles||[])
      } : null
      if(_pFsid3){
        if(_pFsid3.versionHistoryHandle){
          const btn=document.createElement('button')
          btn.className='hsi-subtab-btn'+(activeSubFile==='__versionhistory'?' active':'')
          btn.textContent='📋 Version History'
          btn.onclick=()=>activateHsiTab(sid,tabId,'__versionhistory')
          stBar.appendChild(btn)
        }
        if(_pFsid3.availabilityHandles?.length){
          const btn=document.createElement('button')
          btn.className='hsi-subtab-btn'+(activeSubFile?.startsWith('__availability')?' active':'')
          btn.textContent='🟢 Availability'
          btn.onclick=()=>activateHsiTab(sid,tabId,'__availability-0')
          stBar.appendChild(btn)
        }
      }
    }
    panel.appendChild(stBar)
  }

  // ── Content area ──────────────────────────────────────────────────────────
  const contentArea = document.createElement('div')
  contentArea.className = 'hsi-content-area'
  panel.appendChild(contentArea)

  // ── New format: hsi-config — render INI files with Pure/Explained toggle ──
  if(tab.type==='hsi-config'){
    const dbName = activeSubFile
    const db = s.hsiConfigData.databases.find(d=>d.name===dbName)
    if(!db){ contentArea.innerHTML = `<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>Database folder <code>${escHtml(dbName||'')}</code> not found.</span></div>`; return }
    contentArea.innerHTML = '<div style="color:#A19F9D;font-size:12px;padding:8px;">Loading…</div>'
    // Parse reference data once, then cache in hsiConfigData.parsedRef
    if(!s.hsiConfigData.parsedRef){
      const pr={}
      for(const [name,handle] of Object.entries(s.hsiConfigData.refHandles||{})){
        try{const f=await handle.getFile();pr[name]=parseRefIni(await f.text())}catch(e){}
      }
      if(Object.keys(pr).length===0&&typeof BUNDLED_CONFIG_INI!=='undefined'){
        for(const [name,text] of Object.entries(BUNDLED_CONFIG_INI)){
          pr[name]=parseRefIni(text)
        }
      }
      s.hsiConfigData.parsedRef=pr
    }
    s.configRefData = s.hsiConfigData.parsedRef
    const hasRef = Object.keys(s.hsiConfigData.parsedRef).length > 0
    if(!s.configViewMode) s.configViewMode='pure'
    const mode = s.configViewMode
    const btnStyle=(active)=>`padding:5px 14px;border:none;background:${active?'#0078D4':'#fff'};color:${active?'#fff':'#323130'};cursor:pointer;font-family:inherit;font-size:12px;`
    const parts=[]
    parts.push(`<div style="margin-bottom:14px;display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
    <div style="display:flex;border:1px solid #EDEBE9;border-radius:2px;overflow:hidden;">
      <button onclick="hsiConfigToggleView('explained','${sid}','${tabId}','${escHtml(dbName)}')" style="${btnStyle(mode==='explained')}">Explained</button>
      <button onclick="hsiConfigToggleView('pure','${sid}','${tabId}','${escHtml(dbName)}')" style="${btnStyle(mode==='pure')}border-left:1px solid #EDEBE9;">Pure</button>
    </div>
    ${mode==='explained'&&hasRef?`<span style="font-size:12px;color:#605E5C;">📚 <a href="https://help.sap.com/docs/SAP_HANA_PLATFORM/009e68bc5f3c440cb31823a3ec4bb95b/4b4d88980622427ab2d6ca8c05448166.html?locale=en-US" target="_blank" style="color:#0078D4;text-decoration:underline;">SAP HANA Parameter Reference</a></span>`:''}
    <button onclick="hsiConfigShowCopyModal('${sid}','${tabId}','${escHtml(dbName)}')" style="padding:5px 14px;background:#F3F2F1;color:#323130;border:1px solid #EDEBE9;border-radius:2px;font-family:inherit;font-size:12px;cursor:pointer;">📋 Copy config</button>
  </div>`)
    parts.push(`<div style="margin-bottom:14px;padding:8px 12px;background:#EFF6FF;border:1px solid #BAD7FF;border-radius:2px;font-size:12px;display:flex;align-items:center;gap:10px;">⚙️ <strong>${escHtml(dbName)}</strong> &nbsp;·&nbsp; ${hasRef?'<span style="color:#107C10;">✓ reference data available</span>':'<span style="color:#A19F9D;">no reference data</span>'}</div>`)
    if(mode==='explained'){
      if(!hasRef){
        parts.push(`<div style="margin:24px 0;padding:20px;background:#F3F2F1;border:1px solid #EDEBE9;border-radius:4px;text-align:center;">
          <div style="color:#605E5C;font-size:13px;margin-bottom:12px;">No reference data available. Select a reference folder to enable the Explained view.</div>
          <button onclick="hsiConfigPickRefFolder('${sid}','${tabId}','${escHtml(dbName)}')" style="padding:7px 16px;background:#0078D4;color:#fff;border:none;border-radius:2px;cursor:pointer;font-family:inherit;font-size:13px;">📁 Load reference folder…</button>
        </div>`)
      } else {
        for(const {name,handle,content} of db.iniHandles){
          try{const text=content!==undefined?content:await (await handle.getFile()).text();parts.push(renderIniFile(name,text))}catch(e){}
        }
      }
    } else {
      for(const {name,handle,content} of db.iniHandles){
        try{
          const text=content!==undefined?content:await (await handle.getFile()).text()
          parts.push(`<div class="card" style="margin-bottom:18px;"><div class="card-title">📄 ${escHtml(name)}</div><div class="card-body" style="padding:0;overflow-x:auto;"><pre style="margin:0;padding:10px 12px;font-family:Consolas,monospace;font-size:11px;line-height:1.4;white-space:pre;color:#323130;">${escHtml(text)}</pre></div></div>`)
        }catch(e){}
      }
    }
    contentArea.innerHTML = parts.join('') || '<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>No .ini files found.</span></div>'
    return
  }

  // ── Markdown file rendering ────────────────────────────────────────────────
  if(tab.type==='md-file'){
    const fileHandle = s.hsiMdFiles?.[tab.file]
    if(!fileHandle){ contentArea.innerHTML = `<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>File <code>${escHtml(tab.file)}</code> not found.</span></div>`; return }
    contentArea.innerHTML = '<div style="color:#A19F9D;font-size:12px;padding:8px;">Loading…</div>'
    try{
      const f = await fileHandle.getFile()
      const txt = await f.text()
      contentArea.innerHTML = `<div class="hsi-md-content">${renderMarkdown(txt)}</div>`
    }catch(e){
      contentArea.innerHTML = `<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>Could not read file: ${escHtml(String(e))}</span></div>`
    }
    return
  }

  // ── Intercept special HANA_DB sub-tabs in static group format ───────────────
  if(tab.type==='group' && tab.label==='HANA_DB' && typeof activeSubFile==='string' && activeSubFile.startsWith('__')){
    const _childFsids3b=fsidSessions.filter(cs=>cs.hsiParentId===sid)
    const _pFsid3=_childFsids3b.length ? {
      versionHistoryHandle: (_childFsids3b.find(cs=>cs.versionHistoryHandle)||{}).versionHistoryHandle||null,
      availabilityHandles: _childFsids3b.flatMap(cs=>cs.availabilityHandles||[])
    } : null
    if(_pFsid3){
      if(activeSubFile==='__versionhistory' && _pFsid3.versionHistoryHandle){
        try{ const f=await _pFsid3.versionHistoryHandle.getFile(); contentArea.innerHTML=renderVersionHistory(await f.text()) }
        catch(e){ contentArea.innerHTML=`<div class="not-found-msg">⚠️ Error loading version history: ${escHtml(String(e?.message||e))}</div>` }
        return
      }
      if(activeSubFile.startsWith('__availability') && _pFsid3.availabilityHandles?.length){
        await _renderHanaDbAvailability(contentArea,_pFsid3,activeSubFile,sid,tabId)
        return
      }
    }
  }

  // ── .log / .md file rendering ─────────────────────────────────────────────
  const fileToLoad = tab.type==='file' ? tab.file : activeSubFile
  if(!fileToLoad){ contentArea.innerHTML = '<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>No file found.</span></div>'; return }

  const resolved = hsiResolveFile(s, fileToLoad)
  if(!resolved){ contentArea.innerHTML = `<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>File <code>${escHtml(fileToLoad)}</code> not found in temp folder.</span></div>`; return }
  const {handle:fileHandle, resolvedName} = resolved

  contentArea.innerHTML = '<div style="color:#A19F9D;font-size:12px;padding:8px;">Loading…</div>'
  try{
    const f = await fileHandle.getFile()
    const txt = await f.text()
    const isMarkdown = resolvedName.toLowerCase().endsWith('.md')
    const baseName = resolvedName.toLowerCase().replace(/\.(log|md)$/,'')
    if(isMarkdown){
      if(baseName.includes('permissions')){
        await renderMdPermFile(contentArea, txt)
      } else {
        contentArea.innerHTML = `<div class="hsi-md-content">${renderMarkdown(txt)}</div>`
      }
    } else {
      contentArea.innerHTML = renderHsiFile(txt, resolvedName)
      if(BUNDLED_FS_REFERENCE&&baseName.includes('permissions'))
        applyBundledFsRef(contentArea)
    }
    if(baseName.includes('network_test')){
      const _netS=activeSess();if(_netS)_netS._nettestRawText=_extractNettestData(txt)
      const btnWrap=document.createElement('div')
      btnWrap.style.cssText='padding:10px 14px 6px;flex-shrink:0;display:flex;gap:8px;flex-wrap:wrap;'
      const _nettestPmts=(window._hanaLensSettings?.aiPrompts||[]).filter(p=>p.title&&p.nettestOnly)
      for(const pmt of _nettestPmts){
        const btn=document.createElement('button')
        btn.textContent='🤖 '+pmt.title
        btn.style.cssText='padding:6px 16px;background:#0070C3;color:#fff;border:none;border-radius:3px;font-family:inherit;font-size:12px;font-weight:500;cursor:pointer;'
        const _sid=_netS?.id;const _pid=pmt.id
        btn.onclick=()=>{if(_sid)runAiPrompt(_sid,_pid)}
        btnWrap.appendChild(btn)
      }
      const btnRaw=document.createElement('button')
      btnRaw.textContent='📄 RAW data'
      btnRaw.style.cssText='padding:6px 16px;background:#F3F2F1;color:#323130;border:1px solid #EDEBE9;border-radius:3px;font-family:inherit;font-size:12px;font-weight:500;cursor:pointer;'
      btnRaw.onclick=()=>showNetworkRawData(txt)
      btnWrap.appendChild(btnRaw)
      contentArea.insertBefore(btnWrap,contentArea.firstChild)
    }
  }catch(e){
    const p=fileHandle?._path||''
    const pathHtml=p?`<br><span style="font-size:10px;color:#605E5C;word-break:break-all;">Path: ${escHtml(p)}</span>`:''
    contentArea.innerHTML=`<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>${escHtml(String(e))}${pathHtml}</span></div>`
  }
}

// ─── LCM Logs helpers ────────────────────────────────────────────────────────

let _lcmFileHandles=[]

// ─── Dynamic HSI explorer helpers ────────────────────────────────────────────

let _hsiExplHandles = []
let _hsiRteDirEntries = []  // [{sid, files:[{name,handle}]}] — runtime dump folders detected in explorer

async function hsiLoadRteDumpsFromDir(idx){
  const entry = _hsiRteDirEntries[idx]
  if(!entry) return
  const s = sess(entry.sid)
  if(!s) return
  const existing = new Set(s.rteDumpHandles.map(d=>d.filename))
  let added = 0
  for(const {name, handle} of entry.files){
    if(existing.has(name)) continue
    const parsed = parseRuntimeDumpFilename(name)
    if(!parsed) continue
    s.rteDumpHandles.push({...parsed, handle, scannedPath:'', tenant:'', _idx:0})
    added++
  }
  if(added > 0){
    s.rteDumpHandles.sort((a,b)=>{
      const h=a.virtualHost.localeCompare(b.virtualHost); if(h!==0)return h
      const sv=a.serviceName.localeCompare(b.serviceName); if(sv!==0)return sv
      return b.datetime.localeCompare(a.datetime)
    })
    s.rteDumpHandles.forEach((d,i)=>d._idx=i)
    renderNavTree()
  }
  activeFsidId = entry.sid
  activateNav(null, 'rtedumps')
}

// Inline file viewer — keeps the HSI panel (sub-tab bar) intact
async function _hsiExplOpenInline(contentArea, fileHandle, backFn){
  const MAX_DIRECT = (window._hanaLensSettings?.messagesInitLoadMB || 10) * 1024 * 1024
  const CHUNK = MAX_DIRECT
  const filePath = fileHandle._path
  const fileSize = fileHandle._meta?.size ?? 0
  const largeMode = fileSize > MAX_DIRECT && filePath && window.__TAURI__

  contentArea.innerHTML = '<div style="color:#A19F9D;font-size:12px;padding:8px;">Loading…</div>'
  try{
    let txt = ''
    let loadedOffset = 0

    if(largeMode){
      const raw = await invoke('read_file_range',{path:filePath,offset:0,length:CHUNK})
      const cut = raw.lastIndexOf('\n'); txt = cut>0 ? raw.slice(0,cut+1) : raw
      loadedOffset = cut > 0 ? cut + 1 : raw.length
    } else {
      const f = await fileHandle.getFile(); txt = await f.text()
      loadedOffset = fileSize
    }

    let lines = txt.split('\n')
    if(lines.length && lines[lines.length-1] === '') lines.pop()
    const wrapper = document.createElement('div')
    wrapper.style.cssText = 'display:flex;flex-direction:column;height:100%;'

    // ── Up / breadcrumb bar ───────────────────────────────────────────────
    const upBar = document.createElement('div')
    upBar.style.cssText = 'padding:5px 10px;background:#F3F2F1;border-bottom:1px solid #EDEBE9;display:flex;align-items:center;gap:8px;font-size:12px;flex-shrink:0;'
    const upBtn = document.createElement('button')
    upBtn.innerHTML = '&#8593; ..'
    upBtn.title = 'Back to folder'
    upBtn.style.cssText = 'background:#fff;border:1px solid #EDEBE9;border-radius:2px;color:#323130;cursor:pointer;font-size:12px;padding:2px 8px;'
    upBtn.onclick = () => { _ctrlSelAlive = false; _simpleSelCleanup?.(); backFn() }
    upBar.appendChild(upBtn)
    const nameSpan = document.createElement('span')
    nameSpan.style.cssText = 'color:#605E5C;font-family:Consolas,monospace;font-size:11px;'
    nameSpan.textContent = fileHandle.name + (fileSize ? '  (' + _fmtBytes(fileSize) + ')' : '')
    upBar.appendChild(nameSpan)
    const copyBtn = document.createElement('button')
    copyBtn.title = 'Copy loaded text'
    copyBtn.innerHTML = '&#128203;'
    copyBtn.style.cssText = 'margin-left:auto;background:none;border:none;cursor:pointer;font-size:14px;padding:0 4px;color:#605E5C;'
    copyBtn.onclick = () => navigator.clipboard?.writeText(txt).catch(()=>{})
    upBar.appendChild(copyBtn)
    wrapper.appendChild(upBar)

    // ── Large-file notice ─────────────────────────────────────────────────
    if(largeMode){
      const notice = document.createElement('div')
      notice.style.cssText = 'padding:5px 12px;background:#FFF4CE;border-bottom:1px solid #F7E28A;font-size:11px;color:#605E5C;display:flex;align-items:center;gap:10px;flex-shrink:0;'
      notice.innerHTML = `<span>⚠ Large file — showing first ${_fmtBytes(Math.min(loadedOffset,fileSize))} of ${_fmtBytes(fileSize)}.</span>`
      wrapper.appendChild(notice)
    }

    // ── Filter state ──────────────────────────────────────────────────────
    let _filterState = { filterFrom:null, filterTo:null, searchTerms:[], termFilterOnly:false }

    // ── Line list ─────────────────────────────────────────────────────────
    const traceList = document.createElement('div')
    traceList.className = 'trace-list'
    traceList.style.cssText = 'flex:1;overflow-y:auto;'

    let _ctrlSelAlive = true
    function applyFilter(st){
      _filterState = st||_filterState
      const {filterFrom,filterTo,searchTerms,termFilterOnly} = _filterState
      const fromNorm = traceNormalizeFilterVal(filterFrom)
      const toNorm = traceNormalizeFilterVal(filterTo)
      const terms = (searchTerms||[]).filter(t=>(typeof t==='string'?t:t.text)?.trim())
      const termTexts = terms.map(t=>(typeof t==='string'?t:t.text).toLowerCase().trim())
      let shown = 0; traceList.innerHTML = ''
      let rowIdx = 0
      lines.forEach((line, i) => {
        const ts = traceExtractTimestamp(line)
        if(fromNorm && ts && ts < fromNorm) return
        if(toNorm && ts && ts > toNorm) return
        const termHit = termTexts.length===0 || termTexts.some(t=>line.toLowerCase().includes(t))
        if(termFilterOnly && !termHit) return
        if(!termHit && termTexts.length && fromNorm===null && toNorm===null) return
        shown++
        const row = document.createElement('div')
        row.style.cssText = 'display:flex;font-family:Consolas,monospace;font-size:11px;line-height:15px;min-height:15px;'
        row._rowIdx = rowIdx++; row._origLine = line
        let dispLine = escHtml(line)
        if(terms.length){
          // highlight matched terms
          for(const term of terms){
            const text = typeof term==='string'?term:term.text
            const bg = term.bg||(typeof term==='object'?term.bg:null)||'#FFEF9F'
            const fg = term.fg||(typeof term==='object'?term.fg:null)||'#323130'
            if(!text)continue
            dispLine = dispLine.replace(new RegExp(escRegex(escHtml(text)),'gi'),
              m=>`<mark style="background:${bg};color:${fg};">${m}</mark>`)
          }
        }
        row.innerHTML = `<span style="flex-shrink:0;min-width:3.5em;text-align:right;padding:0 8px 0 4px;color:#A19F9D;background:#F3F2F1;border-right:1px solid #EDEBE9;user-select:none;">${i+1}</span><span style="flex:1;padding:0 10px;white-space:pre;">${dispLine}</span>`
        traceList.appendChild(row)
      })
      fh.setInfo(shown < lines.length ? `${shown} / ${lines.length} lines` : `${lines.length} lines`)
      fh.setFilterBtnActive(!!(filterFrom||filterTo||terms.length||termFilterOnly))
      if(_ctrlSelAlive) _attachCtrlRowSelect(traceList, el => el._origLine || '')
    }

    // ── Filter header (shared module) ─────────────────────────────────────
    const fh = _buildFileFilterHeader(wrapper, {
      onApply: (st) => applyFilter(st),
      onClear: () => applyFilter({ filterFrom:null, filterTo:null, searchTerms:[], termFilterOnly:false }),
    })

    // Auto-detect first/last timestamp in loaded lines
    let firstTs=null, lastTs=null
    for(const line of lines){ const ts=traceExtractTimestamp(line); if(ts){firstTs=ts;break} }
    for(let i=lines.length-1;i>=0;i--){ const ts=traceExtractTimestamp(lines[i]); if(ts){lastTs=ts;break} }
    if(firstTs) fh.setFirstLastTs(firstTs, lastTs||null, lastTs?'start · end of file':'start of file · +30 min')

    applyFilter(_filterState)
    wrapper.appendChild(traceList)

    // ── Load-more footer (large files only) ───────────────────────────────
    if(largeMode && loadedOffset < fileSize){
      const moreBar = document.createElement('div')
      moreBar.style.cssText = 'padding:6px 12px;background:#F3F2F1;border-top:1px solid #EDEBE9;display:flex;align-items:center;gap:10px;flex-shrink:0;font-size:12px;'
      const moreBtn = document.createElement('button')
      moreBtn.style.cssText = 'height:28px;padding:0 14px;background:#0078D4;color:#fff;border:none;border-radius:2px;font-size:12px;cursor:pointer;font-family:inherit;'
      const remainBar = document.createElement('span')
      remainBar.style.cssText = 'color:#A19F9D;font-size:11px;'

      const updateRemain = () => {
        const rem = fileSize - Math.min(loadedOffset, fileSize)
        remainBar.textContent = rem > 0 ? `${_fmtBytes(Math.min(loadedOffset,fileSize))} loaded of ${_fmtBytes(fileSize)} — ${_fmtBytes(rem)} remaining` : 'Fully loaded'
        moreBtn.style.display = rem > 0 ? '' : 'none'
      }
      const updateBtn = () => {
        const next = Math.min(CHUNK, fileSize - loadedOffset)
        moreBtn.textContent = `▼ Load next ${_fmtBytes(next)}`
      }
      updateRemain(); updateBtn()

      moreBtn.onclick = async () => {
        if(loadedOffset >= fileSize) return
        moreBtn.disabled = true; moreBtn.textContent = 'Loading…'
        try{
          const raw = await invoke('read_file_range',{path:filePath,offset:loadedOffset,length:CHUNK})
          const cut = raw.lastIndexOf('\n'); const chunk = cut>0 ? raw.slice(0,cut+1) : raw
          loadedOffset += cut > 0 ? cut + 1 : raw.length
          if(loadedOffset > fileSize) loadedOffset = fileSize
          const newLines = chunk.split('\n')
          if(newLines.length && newLines[newLines.length-1] === '') newLines.pop()
          lines = lines.concat(newLines)
          // Update lastTs bound and re-apply filter with new lines
          for(let i=lines.length-1;i>=0;i--){ const ts=traceExtractTimestamp(lines[i]); if(ts){lastTs=ts;break} }
          if(lastTs) fh.setFirstLastTs(firstTs, lastTs, null)
          applyFilter(_filterState)
          updateRemain(); updateBtn()
        }catch(e){ moreBtn.textContent='✗ Error: '+String(e) }
        moreBtn.disabled = false
      }
      moreBar.appendChild(moreBtn); moreBar.appendChild(remainBar)
      wrapper.appendChild(moreBar)
    }

    contentArea.innerHTML = ''; contentArea.appendChild(wrapper)
  }catch(e){
    contentArea.innerHTML = `<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>Could not read file: ${escHtml(String(e))}</span></div>`
  }
}

async function _hsiRenderDynTab(contentArea, dynTab, s){
  if(dynTab.type === 'dyn-explorer') return hsiRenderExplorerContent(contentArea, dynTab.handle, s.id)
  if(dynTab.type === 'dyn-config') return _hsiRenderIniViewerTab(contentArea, s)
  const handle = dynTab.handle
  if(!handle){ contentArea.innerHTML=`<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>File not found.</span></div>`; return }
  contentArea.innerHTML='<div style="color:#A19F9D;font-size:12px;padding:8px;">Loading…</div>'
  try{
    const f = await handle.getFile()
    const txt = await f.text()
    if(dynTab.type === 'dyn-perm') await renderMdPermFile(contentArea, txt)
    else contentArea.innerHTML = `<div class="hsi-md-content">${renderMarkdown(txt)}</div>`
    const fname=(dynTab.file||handle.name||'').toLowerCase()
    if(fname.includes('network_test')){
      const _netS=activeSess();if(_netS)_netS._nettestRawText=_extractNettestData(txt)
      const btnWrap=document.createElement('div')
      btnWrap.style.cssText='padding:10px 14px 6px;flex-shrink:0;display:flex;gap:8px;flex-wrap:wrap;'
      const _nettestPmts=(window._hanaLensSettings?.aiPrompts||[]).filter(p=>p.title&&p.nettestOnly)
      for(const pmt of _nettestPmts){
        const btn=document.createElement('button')
        btn.textContent='🤖 '+pmt.title
        btn.style.cssText='padding:6px 16px;background:#0070C3;color:#fff;border:none;border-radius:3px;font-family:inherit;font-size:12px;font-weight:500;cursor:pointer;'
        const _sid=_netS?.id;const _pid=pmt.id
        btn.onclick=()=>{if(_sid)runAiPrompt(_sid,_pid)}
        btnWrap.appendChild(btn)
      }
      const btnRaw=document.createElement('button')
      btnRaw.textContent='📄 RAW data'
      btnRaw.style.cssText='padding:6px 16px;background:#F3F2F1;color:#323130;border:1px solid #EDEBE9;border-radius:3px;font-family:inherit;font-size:12px;font-weight:500;cursor:pointer;'
      btnRaw.onclick=()=>showNetworkRawData(txt)
      btnWrap.appendChild(btnRaw)
      contentArea.insertBefore(btnWrap,contentArea.firstChild)
    }
  }catch(e){
    contentArea.innerHTML=`<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>Error: ${escHtml(String(e))}</span></div>`
  }
}

async function _hsiRenderIniViewerTab(contentArea, s){
  if(!s.hsiConfigData?.databases?.length){
    contentArea.innerHTML=`<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>No HANA Configuration data found.</span></div>`; return
  }
  if(!s.hsiConfigData.parsedRef){
    const pr={}
    for(const [name,handle] of Object.entries(s.hsiConfigData.refHandles||{})){
      try{const f=await handle.getFile();pr[name]=parseRefIni(await f.text())}catch(e){}
    }
    if(!Object.keys(pr).length&&typeof BUNDLED_CONFIG_INI!=='undefined'){
      for(const [name,text] of Object.entries(BUNDLED_CONFIG_INI)) pr[name]=parseRefIni(text)
    }
    s.hsiConfigData.parsedRef=pr
  }
  s.configRefData=s.hsiConfigData.parsedRef
  const hasRef=Object.keys(s.hsiConfigData.parsedRef||{}).length>0
  if(!s.configViewMode) s.configViewMode='pure'
  contentArea.innerHTML='<div style="color:#A19F9D;font-size:12px;padding:8px;">Loading…</div>'
  const parts=[]
  for(const db of s.hsiConfigData.databases){
    parts.push(`<div style="margin-bottom:10px;padding:8px 12px;background:#EFF6FF;border:1px solid #BAD7FF;border-radius:2px;font-size:12px;"><strong>⚙️ ${escHtml(db.name)}</strong></div>`)
    if(hasRef&&s.configViewMode==='explained'){
      for(const {name,handle,content} of db.iniHandles){
        try{const text=content!==undefined?content:await(await handle.getFile()).text();parts.push(renderIniFile(name,text))}catch(e){}
      }
    } else {
      for(const {name,handle,content} of db.iniHandles){
        try{
          const text=content!==undefined?content:await(await handle.getFile()).text()
          parts.push(`<div class="card" style="margin-bottom:18px;"><div class="card-title">📄 ${escHtml(name)}</div><div class="card-body" style="padding:0;overflow-x:auto;"><pre style="margin:0;padding:10px 12px;font-family:Consolas,monospace;font-size:11px;line-height:1.4;white-space:pre;color:#323130;">${escHtml(text)}</pre></div></div>`)
        }catch(e){}
      }
    }
  }
  contentArea.innerHTML=parts.join('')||'<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>No .ini files found.</span></div>'
}

function hsiRenderExplorer(panel, s, tab){
  const contentArea = document.createElement('div')
  contentArea.className = 'hsi-content-area'
  panel.appendChild(contentArea)
  hsiRenderExplorerContent(contentArea, tab.handle, s.id)
}

// ══════════════════════════════════════════════════════════════════════════
// SAR (System Activity Reporter) viewer
// ══════════════════════════════════════════════════════════════════════════

const _SAR_PALETTE=['#0078D4','#107C10','#D83B01','#8764B8','#038387','#D47500','#A4262C','#B146C2','#00B7C3','#004E8C','#881798','#69797E']
const _sarState={}  // cid → {chart, visibleMetrics, parsedData, cid}

function _sarParseFile(txt){
  const lines=txt.replace(/\r\n/g,'\n').replace(/\r/g,'\n').split('\n')
  let fileDate=null, curHeaders=null, hasCpuCol=false
  const globalRestarts=[], sections=[]
  let curTs=[], curRows=[]
  const flushSection=()=>{
    if(curHeaders&&curRows.length) sections.push({headers:curHeaders,timestamps:[...curTs],rows:[...curRows],hasCpu:hasCpuCol})
    curTs=[]; curRows=[]
  }
  for(const line of lines){
    const t=line.trim(); if(!t) continue
    if(t.startsWith('Linux')){
      const dm=t.match(/\b(\d{2})\/(\d{2})\/(\d{2})\b/)
      if(dm) fileDate=`20${dm[3]}-${dm[1]}-${dm[2]}`
      continue
    }
    const rm=t.match(/^(\d{2}:\d{2}:\d{2})\s+LINUX RESTART/)
    if(rm){ if(fileDate) globalRestarts.push(_sarTimeToMs(fileDate,rm[1])); continue }
    if(/^Average:/.test(t)) continue
    const lm=t.match(/^(\d{2}:\d{2}:\d{2})\s+(.+)$/)
    if(!lm) continue
    const [,timeStr,rest]=lm
    const parts=rest.trim().split(/\s+/)
    if(!/^(all|\d)/.test(parts[0])){
      flushSection()
      curHeaders=[...parts]; hasCpuCol=curHeaders[0]==='CPU'
      if(hasCpuCol) curHeaders=curHeaders.slice(1)
      continue
    }
    if(!curHeaders||!fileDate) continue
    const ms=_sarTimeToMs(fileDate,timeStr)
    if(hasCpuCol){
      if(parts[0]!=='all') continue
      curTs.push(ms); curRows.push(parts.slice(1).map(v=>parseFloat(v)))
    } else {
      curTs.push(ms); curRows.push(parts.map(v=>parseFloat(v)))
    }
  }
  flushSection()
  // Pick best section: prefer CPU (hasCpu flag), else largest by row count
  let best=sections.find(s=>s.hasCpu)
  if(!best) best=sections.reduce((a,b)=>(!a||b.rows.length>a.rows.length)?b:a, null)
  if(!best) return{headers:[],timestamps:[],values:[],restarts:globalRestarts,fileDate}
  const nM=best.headers.length
  const values=Array.from({length:nM},(_,mi)=>best.rows.map(r=>r[mi]??NaN))
  return{headers:best.headers, timestamps:best.timestamps, values, restarts:globalRestarts, fileDate}
}

function _sarTimeToMs(dateStr,timeStr){
  return new Date(`${dateStr}T${timeStr}`).getTime()
}

function _sarDiaryLabel(filename){
  const m=filename.match(/sar?(\d{4})(\d{2})(\d{2})/)
  if(!m) return filename
  const MONTHS=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
  return`${MONTHS[parseInt(m[2])-1]} ${m[3]}, ${m[1]}`
}

async function sarRenderFolder(container, dirHandle, sid){
  const items=[]
  for await(const [name,handle] of dirHandle.entries())
    if(handle.kind==='file') items.push({name,handle})
  const diaryItems=items.filter(i=>/^sar?\d{8}\.txt$/i.test(i.name)).sort((a,b)=>a.name.localeCompare(b.name))
  const liveU=items.find(i=>i.name.toLowerCase()==='sar_live_u.txt')
  const liveB=items.find(i=>i.name.toLowerCase()==='sar_live_b.txt')
  const liveQ=items.find(i=>i.name.toLowerCase()==='sar_live_q.txt')
  const hasLive=!!(liveU||liveB||liveQ)
  if(!hasLive&&!diaryItems.length) return false

  const cid='sar-'+sid+'-'+dirHandle.name.replace(/[^a-z0-9]/gi,'-').toLowerCase()
  if(!_sarState[cid]) _sarState[cid]={chart:null, visibleMetrics:new Set(), parsedData:null, cid}
  const st=_sarState[cid]

  // Build outer tab bar (Live | Diary dates)
  const outerTabs=[]
  if(hasLive) outerTabs.push({id:'live', label:'📊 Live'})
  diaryItems.forEach(di=>outerTabs.push({id:'diary-'+di.name, label:`📅 ${_sarDiaryLabel(di.name)}`, handle:di.handle}))

  container.style.cssText='padding:0;overflow:hidden;display:flex;flex-direction:column;height:100%;'
  container.innerHTML=''
  const tabBar=document.createElement('div')
  tabBar.style.cssText='display:flex;border-bottom:1px solid #EDEBE9;background:#F3F2F1;padding:0 12px;overflow-x:auto;white-space:nowrap;flex-shrink:0;'
  container.appendChild(tabBar)
  const body=document.createElement('div')
  body.style.cssText='flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden;'
  container.appendChild(body)

  const switchOuter=async(tabId)=>{
    tabBar.querySelectorAll('button').forEach(b=>{
      const a=b.dataset.tabId===tabId
      b.style.color=a?'#0078D4':'#605E5C'; b.style.borderBottom=a?'2px solid #0078D4':'2px solid transparent'
      b.style.fontWeight=a?'600':'normal'; b.style.background=a?'#EFF6FC':'transparent'
    })
    body.innerHTML='<div style="color:#A19F9D;font-size:12px;padding:12px;">Loading…</div>'
    if(tabId==='live'){
      await _sarRenderLive(body,{u:liveU,b:liveB,q:liveQ},cid)
    } else {
      const tab=outerTabs.find(t=>t.id===tabId)
      if(tab?.handle){
        try{
          const f=await tab.handle.getFile(); const txt=await f.text()
          const parsed=_sarParseFile(txt)
          _sarBuildView(body, parsed, cid, _sarDiaryLabel(tab.handle.name))
        }catch(e){ body.innerHTML=`<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>Error: ${escHtml(String(e))}</span></div>` }
      }
    }
  }
  outerTabs.forEach(tab=>{
    const btn=document.createElement('button')
    btn.dataset.tabId=tab.id
    btn.style.cssText='display:inline-flex;align-items:center;height:36px;padding:0 14px;border:none;border-bottom:2px solid transparent;background:transparent;font-family:inherit;font-size:12px;color:#605E5C;cursor:pointer;white-space:nowrap;'
    btn.textContent=tab.label; btn.onclick=()=>switchOuter(tab.id); tabBar.appendChild(btn)
  })
  switchOuter(outerTabs[0].id)
  return true
}

async function _sarRenderLive(body, liveItems, cid){
  const subTabs=[]
  if(liveItems.u) subTabs.push({id:'cpu',  label:'CPU',      handle:liveItems.u.handle})
  if(liveItems.b) subTabs.push({id:'block',label:'Block I/O', handle:liveItems.b.handle})
  if(liveItems.q) subTabs.push({id:'queue',label:'Queue/Load',handle:liveItems.q.handle})
  if(!subTabs.length){ body.innerHTML='<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>No live SAR files found.</span></div>'; return }
  if(subTabs.length===1){
    try{
      const f=await subTabs[0].handle.getFile(); const txt=await f.text()
      _sarBuildView(body, _sarParseFile(txt), cid, 'Live — '+subTabs[0].label)
    }catch(e){ body.innerHTML=`<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>Error: ${escHtml(String(e))}</span></div>` }
    return
  }
  // Multiple sub-tabs
  const subBar=document.createElement('div')
  subBar.style.cssText='display:flex;gap:2px;padding:6px 12px 0;background:#F8F8F7;border-bottom:1px solid #EDEBE9;flex-shrink:0;'
  body.innerHTML=''; body.appendChild(subBar)
  const subContent=document.createElement('div')
  subContent.style.cssText='flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden;'
  body.appendChild(subContent)

  const switchSub=async(tabId)=>{
    subBar.querySelectorAll('button').forEach(b=>{
      const a=b.dataset.tabId===tabId
      b.style.background=a?'#fff':'#e9ecef'; b.style.fontWeight=a?'700':'normal'
      b.style.color=a?'#0d6efd':'#495057'; b.style.borderBottomColor=a?'#0d6efd':'transparent'
    })
    subContent.innerHTML='<div style="color:#A19F9D;font-size:12px;padding:12px;">Loading…</div>'
    const tab=subTabs.find(t=>t.id===tabId); if(!tab) return
    try{
      const f=await tab.handle.getFile(); const txt=await f.text()
      _sarBuildView(subContent, _sarParseFile(txt), cid+'-'+tabId, `Live — ${tab.label}`)
    }catch(e){ subContent.innerHTML=`<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>Error: ${escHtml(String(e))}</span></div>` }
  }
  subTabs.forEach(tab=>{
    const btn=document.createElement('button')
    btn.dataset.tabId=tab.id
    btn.style.cssText='display:inline-flex;align-items:center;height:28px;padding:0 14px;border:1px solid #dee2e6;border-bottom:none;border-radius:6px 6px 0 0;background:#e9ecef;font-family:inherit;font-size:11px;color:#495057;cursor:pointer;white-space:nowrap;'
    btn.textContent=tab.label; btn.onclick=()=>switchSub(tab.id); subBar.appendChild(btn)
  })
  switchSub(subTabs[0].id)
}

function _sarBuildView(wrapper, parsed, cid, title){
  if(!_sarState[cid]) _sarState[cid]={chart:null, visibleMetrics:new Set(), parsedData:null, cid}
  const st=_sarState[cid]
  if(st.chart){st.chart.destroy();st.chart=null}
  st.parsedData=parsed

  // Default visible metrics
  const CPU_VIS=new Set(['%user','%usr','%system','%sys','%iowait'])
  const IO_VIS=new Set(['tps','bwrtn/s','bread/s'])
  const Q_VIS=new Set(['ldavg-1','ldavg-5','ldavg-15','runq-sz'])
  st.visibleMetrics=new Set(parsed.headers.filter(h=>CPU_VIS.has(h)||IO_VIS.has(h)||Q_VIS.has(h)))
  if(!st.visibleMetrics.size) parsed.headers.slice(0,4).forEach(h=>st.visibleMetrics.add(h))

  wrapper.innerHTML=''
  // info bar
  const infoBar=document.createElement('div')
  infoBar.style.cssText='flex-shrink:0;padding:3px 12px;font-size:10px;color:#605E5C;background:#FAFAF9;border-bottom:1px solid #EDEBE9;display:flex;align-items:center;justify-content:space-between;'
  infoBar.innerHTML=`<span><strong>📊 ${escHtml(title)}</strong> &nbsp;·&nbsp; ${parsed.timestamps.length.toLocaleString()} data points${parsed.restarts.length?` &nbsp;·&nbsp; <span style="color:#D83B01;">⚡ ${parsed.restarts.length} restart${parsed.restarts.length>1?'s':''}</span>`:''}</span><span id="${cid}-pts" style="color:#A19F9D;"></span>`
  wrapper.appendChild(infoBar)

  // Main body: chart + param panel
  const mainDiv=document.createElement('div')
  mainDiv.style.cssText='flex:1;min-height:0;display:flex;overflow:hidden;'
  wrapper.appendChild(mainDiv)
  const chartArea=document.createElement('div')
  chartArea.style.cssText='flex:1;min-width:0;position:relative;'
  mainDiv.appendChild(chartArea)
  const canvas=document.createElement('canvas')
  canvas.id=cid+'-canvas'
  canvas.style.cssText='position:absolute;top:8px;left:8px;right:8px;bottom:8px;width:calc(100% - 16px) !important;height:calc(100% - 16px) !important;'
  chartArea.appendChild(canvas)

  // Param panel
  const panel=document.createElement('div')
  panel.style.cssText='width:200px;flex-shrink:0;border-left:1px solid #EDEBE9;display:flex;flex-direction:column;overflow:hidden;background:#FAFAF9;'
  mainDiv.appendChild(panel)
  const panelHdr=document.createElement('div')
  panelHdr.style.cssText='padding:6px 10px;font-size:10px;font-weight:700;color:#605E5C;background:#F3F2F1;border-bottom:1px solid #EDEBE9;flex-shrink:0;text-transform:uppercase;letter-spacing:0.04em;'
  panelHdr.textContent='Metrics'
  panel.appendChild(panelHdr)
  const panelRows=document.createElement('div')
  panelRows.id=cid+'-param-rows'
  panelRows.style.cssText='flex:1;overflow-y:auto;'
  panel.appendChild(panelRows)
  _sarUpdateParamPanel(cid)

  sarDraw(cid)
}

function _sarUpdateParamPanel(cid){
  const st=_sarState[cid]; if(!st) return
  const el=document.getElementById(cid+'-param-rows'); if(!el) return
  const html=st.parsedData.headers.map((h,mi)=>{
    const color=_SAR_PALETTE[mi%_SAR_PALETTE.length]
    const chk=st.visibleMetrics.has(h)
    return`<div style="display:flex;align-items:center;gap:6px;padding:5px 8px;font-size:11px;cursor:pointer;border-bottom:1px solid #F3F2F1;border-left:3px solid ${chk?color:'transparent'};${chk?'background:#F5F9FF;':''}" onclick="sarToggleMetric(${JSON.stringify(cid)},${JSON.stringify(h)})">
      <span style="width:10px;height:10px;border-radius:50%;background:${chk?color:'#C8C6C4'};flex-shrink:0;"></span>
      <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;">${escHtml(h)}</span>
    </div>`
  }).join('')
  el.innerHTML=html
}

function sarToggleMetric(cid, metricName){
  const st=_sarState[cid]; if(!st) return
  if(st.visibleMetrics.has(metricName)) st.visibleMetrics.delete(metricName)
  else st.visibleMetrics.add(metricName)
  _sarUpdateParamPanel(cid)
  sarDraw(cid)
}

function sarDraw(cid){
  const st=_sarState[cid]; if(!st) return
  const canvas=document.getElementById(cid+'-canvas'); if(!canvas) return
  const{parsedData,visibleMetrics}=st
  if(st.chart){st.chart.destroy();st.chart=null}
  const{headers,timestamps,values,restarts}=parsedData
  const MAX=1500
  const datasets=headers.map((h,mi)=>{
    const{xs,ys}=_nscLttb(timestamps,values[mi],MAX)
    return{
      label:h, data:xs.map((x,i)=>({x,y:ys[i]})),
      borderColor:_SAR_PALETTE[mi%_SAR_PALETTE.length],
      backgroundColor:_SAR_PALETTE[mi%_SAR_PALETTE.length]+'18',
      borderWidth:1.5, pointRadius:0, pointHoverRadius:3, tension:0.2,
      hidden:!visibleMetrics.has(h)
    }
  })
  const spanMs=timestamps.length>1?timestamps[timestamps.length-1]-timestamps[0]:0
  const xTickCb=v=>{const d=new Date(v),hh=String(d.getHours()).padStart(2,'0'),mm=String(d.getMinutes()).padStart(2,'0');return spanMs>86400000?`${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')} ${hh}:${mm}`:`${hh}:${mm}`}

  // Determine if this is a % metric group (use fixed 0-100 scale) or free-scale
  const visHdrs=[...visibleMetrics].filter(h=>headers.includes(h))
  const isPct=visHdrs.length>0&&visHdrs.every(h=>/^%|idle$|wait$/i.test(h))
  const scales={x:{type:'linear',ticks:{maxTicksLimit:8,callback:xTickCb,maxRotation:0},grid:{color:'rgba(0,0,0,0.05)'}}}
  headers.forEach((_,mi)=>{
    const h=headers[mi],isPctM=/^%|idle$|wait$/i.test(h)
    const yMax=isPctM?100:undefined
    scales['y-'+mi]={type:'linear',display:false,min:0,max:yMax,suggestedMax:yMax?undefined:undefined,grid:{drawOnChartArea:mi===0,color:'rgba(0,0,0,0.06)'}}
    datasets[mi].yAxisID='y-'+mi
  })

  // Restart annotation plugin
  const restartPlugin={id:'sarRestarts',afterDraw:(chart)=>{
    if(!restarts.length) return
    const ctx=chart.ctx,xScale=chart.scales.x
    ctx.save(); ctx.strokeStyle='#D83B01'; ctx.setLineDash([4,3]); ctx.lineWidth=1.5
    restarts.forEach(ms=>{
      const x=xScale.getPixelForValue(ms)
      if(x<chart.chartArea.left||x>chart.chartArea.right) return
      ctx.beginPath(); ctx.moveTo(x,chart.chartArea.top); ctx.lineTo(x,chart.chartArea.bottom); ctx.stroke()
    })
    ctx.restore()
  }}

  st.chart=new Chart(canvas,{type:'line',data:{datasets},options:{
    responsive:true,maintainAspectRatio:false,animation:false,
    interaction:{intersect:false,mode:'index'},
    plugins:{legend:{display:false},tooltip:{callbacks:{
      title:items=>{const ms=items[0]?.parsed?.x||0;const d=new Date(ms);return`${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}:${String(d.getSeconds()).padStart(2,'0')}`},
      label:item=>{if(item.dataset.hidden)return null;const v=item.parsed.y;return`${item.dataset.label}: ${typeof v==='number'?v.toLocaleString(undefined,{maximumFractionDigits:2}):'-'}`}
    }}},
    scales
  },plugins:[restartPlugin]})
  const ptsEl=document.getElementById(cid+'-pts')
  if(ptsEl) ptsEl.textContent=`${timestamps.length.toLocaleString()} pts${timestamps.length>MAX?` · LTTB→${MAX}`:''}`
}

async function hsiRenderExplorerContent(container, dirHandle, sid){
  _hsiExplHandles = []
  _hsiRteDirEntries = []
  container.innerHTML = '<div style="color:#A19F9D;font-size:12px;padding:8px;">Loading…</div>'
  try{
    // SAR folder detection — renders chart viewer instead of file list
    if(await sarRenderFolder(container, dirHandle, sid)) return
    const items = []
    for await(const [name, handle] of dirHandle.entries()) items.push({name, handle})
    items.sort((a,b) => {
      const ad=a.handle.kind==='directory', bd=b.handle.kind==='directory'
      if(ad!==bd) return ad?-1:1
      return a.name.localeCompare(b.name)
    })
    const folderPath = dirHandle._path || ''
    const toolbarHtml = (folderPath && window.__TAURI__)
      ? `<div style="padding:4px 10px;background:#F3F2F1;border-bottom:1px solid #EDEBE9;display:flex;align-items:center;gap:8px;flex-shrink:0;"><button data-path="${escHtml(folderPath)}" onclick="openFolderInExplorer(this.dataset.path)" style="padding:3px 10px;background:#0078D4;color:#fff;border:none;border-radius:2px;cursor:pointer;font-size:11px;font-family:inherit;white-space:nowrap;">📂 Open folder</button></div>`
      : ''
    if(!items.length){ container.innerHTML=toolbarHtml+'<div class="not-found-msg"><span class="nf-icon">📂</span><span>Empty folder.</span></div>'; return }
    const parts = [toolbarHtml].filter(Boolean)
    for(const item of items){
      if(item.handle.kind === 'directory'){
        parts.push(`<div class="lcm-section-hdr">📁 ${escHtml(item.name)}</div>`)
        try{
          const sub=[]
          for await(const [sn,sh] of item.handle.entries()) sub.push({name:sn,handle:sh})
          sub.sort((a,b)=>a.name.localeCompare(b.name))
          // Detect runtimedump .trc files in this subfolder
          const rteDumps = sub.filter(si => si.handle.kind==='file' && /runtimedump/i.test(si.name) && si.name.toLowerCase().endsWith('.trc'))
          if(rteDumps.length){
            const rteIdx = _hsiRteDirEntries.push({sid, files:rteDumps.map(si=>({name:si.name,handle:si.handle}))}) - 1
            parts.push(`<div style="background:#EFF6FC;border:1px solid #BAD7FF;border-radius:4px;padding:8px 12px;margin:4px 0 8px 0;display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
              <span style="font-size:12px;color:#0078D4;font-weight:600;">💥 ${rteDumps.length} runtime dump file${rteDumps.length>1?'s':''} found</span>
              <button onclick="hsiLoadRteDumpsFromDir(${rteIdx})" style="padding:4px 12px;background:#0078D4;color:#fff;border:none;border-radius:2px;cursor:pointer;font-size:11px;font-family:inherit;font-weight:500;white-space:nowrap;">▶ Load in Runtime Dumps viewer</button>
            </div>`)
          }
          for(const si of sub) parts.push(_hsiExplFileRow(si.name, si.handle, item.handle, sid))
        }catch(e){}
      } else {
        parts.push(_hsiExplFileRow(item.name, item.handle, dirHandle, sid))
      }
    }
    container.innerHTML = parts.join('') || '<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>No files.</span></div>'
  }catch(e){
    container.innerHTML=`<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>Error reading folder: ${escHtml(String(e))}</span></div>`
  }
}

function _hsiExplFileRow(name, handle, parentHandle, sid){
  const lname = name.toLowerCase()
  const isXz = lname.endsWith('.xz')
  const isGz = lname.endsWith('.gz')
  const isZip = lname.endsWith('.zip')
  if(isXz || isGz || isZip){
    const p = parentHandle._path||''
    const label = isZip ? '.zip — extract to browse contents' : isGz ? '.gz compressed' : '.xz compressed'
    const icon = '🗜️'
    const btn = (p && window.__TAURI__) ? `<button data-path="${escHtml(p)}" onclick="openFolderInExplorer(this.dataset.path)" style="margin-left:auto;padding:2px 8px;background:#0078D4;color:#fff;border:none;border-radius:2px;cursor:pointer;font-size:10px;flex-shrink:0;">📂 Open folder</button>` : ''
    return `<div class="lcm-file-item" style="cursor:default;"><span class="lcm-file-icon">${icon}</span><span style="color:#323130;">${escHtml(name)}</span><span style="font-size:10px;color:#A19F9D;margin-left:6px;">${label}</span>${btn}</div>`
  }
  const idx = _hsiExplHandles.push({handle, name, parentHandle, sid}) - 1
  const size = handle._meta?.size ?? 0
  const sizeStr = _fmtBytes(size)
  const isLarge = size > 10 * 1024 * 1024
  const sizeHtml = sizeStr ? `<span style="font-size:10px;color:${isLarge?'#C50F1F':'#A19F9D'};margin-left:auto;flex-shrink:0;">${isLarge?'⚠ ':''}${sizeStr}</span>` : ''
  return `<div class="lcm-file-item" onclick="hsiExplOpenFile(${idx})"><span class="lcm-file-icon">${lcmFileIcon(name)}</span><span>${escHtml(name)}</span>${sizeHtml}</div>`
}

async function hsiExplOpenFile(idx){
  const entry = _hsiExplHandles[idx]
  if(!entry) return
  const s = sess(entry.sid)
  if(!s) return
  // Render inline: keep #panel-hsi visible so the sub-tab bar stays
  const panel = document.getElementById('panel-hsi')
  const contentArea = panel?.querySelector('.hsi-content-area')
  if(contentArea){
    const backFn = () => activateHsiTab(entry.sid, s._hsiLastTabId||'', s._hsiLastSubTabId||null)
    await _hsiExplOpenInline(contentArea, entry.handle, backFn)
    return
  }
  // Fallback: trace explorer (only if no panel found)
  s.traceExplorerData = {instanceDir:'hsi-explorer', servers:[{name:'', handle:entry.parentHandle}]}
  s.traceExplState = {
    sid:s.id, serverIdx:0, stack:[], entries:[],
    viewingFile:{name:entry.name, handle:entry.handle, isDir:false, size:null, lastModified:null},
    sortCol:'name', sortDir:'asc', scrollTop:0, serverStates:{}
  }
  activeFsidId = s.id
  activateNav(null, 'traceexplorer')
}

function lcmFileIcon(name){
  const ext=name.split('.').pop().toLowerCase()
  if(ext==='log')return '📋'
  if(ext==='trc')return '📄'
  if(ext==='xml')return '📑'
  if(ext==='cfg')return '⚙️'
  return '📄'
}

function lcmRenderPanel(panel,s,sid,tabId,subTabFile){
  const lcm=s.hsiLcmLogsData
  if(!lcm||!lcm.tools.length){
    const ca=document.createElement('div');ca.className='hsi-content-area'
    ca.innerHTML='<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>No lcm-logs data found.</span></div>'
    panel.appendChild(ca);return
  }
  const stBar=document.createElement('div')
  stBar.className='hsi-subtab-bar'
  const activeTool=subTabFile||lcm.tools[0].name
  lcm.tools.forEach(t=>{
    const btn=document.createElement('button')
    btn.className='hsi-subtab-btn'+(t.name===activeTool?' active':'')
    btn.textContent=t.name
    btn.onclick=()=>activateHsiTab(sid,tabId,t.name)
    stBar.appendChild(btn)
  })
  panel.appendChild(stBar)
  const ca=document.createElement('div');ca.className='hsi-content-area'
  panel.appendChild(ca)
  const tool=lcm.tools.find(t=>t.name===activeTool)
  if(tool) lcmRenderToolView(ca,tool,sid)
}

function lcmRenderToolView(container,tool,sid){
  _lcmFileHandles=[]
  const parts=[]
  if(tool.opFolders.length){
    parts.push('<div class="lcm-section-hdr">Operations</div>')
    tool.opFolders.forEach(op=>{
      const label=op.name
        .replace(/^hdb_[^_]+_/,'')
        .replace(/_(\d{4}-\d{2}-\d{2})_(\d{2})\.(\d{2})\.(\d{2})$/,' · $1 $2:$3')
        .replace(/_/g,' ')
      const fileRows=op.files.map(f=>{
        const idx=_lcmFileHandles.push({handle:f.handle,name:f.name,sid,toolName:tool.name,toolHandle:tool.handle,stackFrame:{name:op.name,handle:op.handle}})-1
        return `<div class="lcm-file-item" onclick="lcmOpenFile(${idx})"><span class="lcm-file-icon">${lcmFileIcon(f.name)}</span>${escHtml(f.name)}</div>`
      }).join('')
      parts.push(`<div class="lcm-op-folder open">
        <div class="lcm-op-header" onclick="this.closest('.lcm-op-folder').classList.toggle('open')"><span class="lcm-op-arrow">▶</span><span>📁 ${escHtml(label)}</span></div>
        <div class="lcm-op-files">${fileRows||'<div style="padding:6px 16px;color:#A19F9D;font-size:11px;">Empty</div>'}</div>
      </div>`)
    })
  }
  if(tool.flatFiles.length){
    parts.push('<div class="lcm-section-hdr">Files</div>')
    tool.flatFiles.forEach(f=>{
      const idx=_lcmFileHandles.push({handle:f.handle,name:f.name,sid,toolName:tool.name,toolHandle:tool.handle,stackFrame:null})-1
      parts.push(`<div class="lcm-file-item" onclick="lcmOpenFile(${idx})"><span class="lcm-file-icon">${lcmFileIcon(f.name)}</span>${escHtml(f.name)}</div>`)
    })
  }
  container.innerHTML=parts.join('')||'<div class="not-found-msg"><span class="nf-icon">⚠️</span><span>No files found.</span></div>'
}

async function lcmOpenFile(idx){
  const entry=_lcmFileHandles[idx]
  if(!entry)return
  const s=sess(entry.sid)
  if(!s)return
  // Render inline: keep #panel-hsi visible so the LCM tool-tab bar stays
  const panel = document.getElementById('panel-hsi')
  const contentArea = panel?.querySelector('.hsi-content-area')
  if(contentArea){
    const backFn = () => activateHsiTab(entry.sid, s._hsiLastTabId||'lcm-logs', s._hsiLastSubTabId||null)
    await _hsiExplOpenInline(contentArea, entry.handle, backFn)
    return
  }
  // Fallback: trace explorer with all LCM tools
  const lcm=s.hsiLcmLogsData
  const toolIdx=lcm?lcm.tools.findIndex(t=>t.name===entry.toolName):0
  s.traceExplorerData={
    instanceDir:'lcm-logs',
    servers:lcm?lcm.tools.map(t=>({name:t.name,handle:t.handle})):[{name:entry.toolName,handle:entry.toolHandle}]
  }
  const stack=entry.stackFrame?[entry.stackFrame]:[]
  s.traceExplState={
    sid:s.id,serverIdx:toolIdx>=0?toolIdx:0,stack,entries:[],
    viewingFile:{name:entry.name,handle:entry.handle,isDir:false,size:null,lastModified:null},
    sortCol:'name',sortDir:'asc',scrollTop:0,serverStates:{}
  }
  activeFsidId=s.id
  activateNav(null,'traceexplorer')
}

function showFsidZipInfo(zipName, hsiLabel, sid, hsiRootPath){
  // Show panel-hsi with an extraction hint for this ZIP
  document.getElementById('empty').style.display = 'none'
  document.querySelectorAll('.content-panel').forEach(p=>{p.classList.remove('active');p.style.display=''})
  const panel = document.getElementById('panel-hsi')
  panel.classList.add('active')
  panel.style.display = 'flex'
  const fsidsPath = hsiRootPath ? hsiRootPath.replace(/\\/g,'/')+ '/FSIDs' : null
  const openBtnHtml = fsidsPath
    ? `<button data-path="${escHtml(fsidsPath)}" onclick="openFolderInExplorer(this.dataset.path)" style="margin-left:8px;padding:8px 20px;background:#0078D4;color:#fff;border:none;border-radius:2px;font-family:inherit;font-size:13px;font-weight:500;cursor:pointer;">📂 Open FSIDs folder</button>`
    : ''
  panel.innerHTML = `<div class="hsi-content-area" style="display:flex;align-items:center;justify-content:center;">
    <div style="max-width:480px;text-align:center;">
      <div style="font-size:40px;margin-bottom:12px;">🗜️</div>
      <div style="font-size:15px;font-weight:600;color:#323130;margin-bottom:10px;">${escHtml(zipName)}</div>
      <div style="font-size:13px;color:#605E5C;line-height:1.6;margin-bottom:18px;">
        This FSID is stored as a ZIP archive and cannot be loaded directly.<br>
        Please extract the archive into the <code style="font-size:11px;background:#F3F2F1;padding:1px 5px;border-radius:2px;">FSIDs/</code> folder of this HSI,
        then reload the HSI using <strong>Load HSI / NETTEST</strong>.
      </div>
      <button onclick="reloadHsiSession('${escHtml(sid)}')" style="padding:8px 20px;background:#107C10;color:#fff;border:none;border-radius:2px;font-family:inherit;font-size:13px;font-weight:500;cursor:pointer;">🔄 Reload HSI</button>${openBtnHtml}
      <div style="margin-top:14px;font-size:11px;color:#A19F9D;">📂 ${escHtml(hsiLabel)} › FSIDs › ${escHtml(zipName)}</div>
    </div>
  </div>`
}

function _extractNettestData(rawText){
  const lines=rawText.split('\n')
  let startIdx=-1,endIdx=lines.length
  for(let i=0;i<lines.length;i++){
    if(startIdx===-1&&/^1\.\s*ICMP Ping Baseline/.test(lines[i])) startIdx=i
    if(startIdx!==-1&&(/^Network Test Summary and Evaluation/.test(lines[i])||/^Phase Results Overview/.test(lines[i]))){ endIdx=i; break }
  }
  return startIdx>=0?lines.slice(startIdx,endIdx).join('\n').trimEnd():rawText
}

function showNetworkJoulePrompt(rawText){
  const extracted=_extractNettestData(rawText)

  const prompt=`You are a Senior SAP HANA Support Expert. Analyze the following network test output and assess whether the network is suitable for SAP HANA (e.g. scale-out, HSR, inter-node communication).

Evaluate each of the following areas and provide a concise verdict per section:

ICMP Ping Baseline — latency (avg/max/mdev), packet loss
Jumbo Frames MTU 9000 — end-to-end MTU support, loss under jumbo load
Routing / Traceroute — hop count, L2 vs. routed path
TCP Single-Stream Bandwidth — throughput, retransmits
TCP Bidirectional Bandwidth — throughput per direction, retransmits
TCP Multi-Stream Bandwidth — aggregate throughput, retransmits
UDP Jitter & Loss (100M / 1G / 10G) — jitter values, loss percentage at each load level

Then provide:

A summary table (test | result | verdict)
A detailed analysis section explaining what each result means in the context of HANA requirements (latency thresholds, bandwidth minimums, jumbo frame relevance, TCP retransmit impact on HSR/replication)
A recommendations section — flag anything missing (e.g. switch interface data), reference relevant SAP Notes where applicable, and note any risks or follow-up actions
Overall verdict: clearly state whether the network is fit for HANA and at what tier (minimum / good / excellent).

Respond in English. Be concise and technical.

--- BEGIN NETWORK TEST OUTPUT ---
${extracted}
--- END NETWORK TEST OUTPUT ---`

  document.getElementById('joule-modal')?.remove()
  const overlay=document.createElement('div')
  overlay.id='joule-modal'
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box;'
  overlay.onclick=e=>{if(e.target===overlay)overlay.remove()}

  const card=document.createElement('div')
  card.style.cssText='background:#fff;border-radius:4px;width:100%;max-width:860px;max-height:90vh;display:flex;flex-direction:column;box-shadow:0 8px 32px rgba(0,0,0,0.28);'

  const hdr=document.createElement('div')
  hdr.style.cssText='padding:12px 16px;border-bottom:1px solid #EDEBE9;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-shrink:0;'
  hdr.innerHTML=`<span style="font-size:13px;font-weight:600;color:#323130;">🤖 SAP Joule Work Desktop — Network Analysis Prompt</span><div style="display:flex;gap:8px;"><button id="joule-copy-btn" style="padding:4px 14px;background:#0078D4;color:#fff;border:none;border-radius:2px;font-family:inherit;font-size:12px;cursor:pointer;">📋 Copy</button><button onclick="document.getElementById('joule-modal').remove()" style="padding:4px 10px;background:#F3F2F1;border:1px solid #EDEBE9;border-radius:2px;font-family:inherit;font-size:12px;cursor:pointer;">✕ Close</button></div>`

  const body=document.createElement('div')
  body.style.cssText='padding:12px 16px;flex:1;overflow:auto;min-height:0;'

  const ta=document.createElement('textarea')
  ta.value=prompt
  ta.readOnly=true
  ta.style.cssText='width:100%;height:100%;min-height:420px;box-sizing:border-box;font-family:Consolas,monospace;font-size:11px;line-height:1.5;border:1px solid #EDEBE9;padding:10px;resize:none;color:#323130;outline:none;'

  body.appendChild(ta)
  card.appendChild(hdr)
  card.appendChild(body)
  overlay.appendChild(card)
  document.body.appendChild(overlay)
  ta.focus(); ta.select()

  document.getElementById('joule-copy-btn').onclick=async()=>{
    try{
      await navigator.clipboard.writeText(prompt)
      const b=document.getElementById('joule-copy-btn')
      b.textContent='✓ Copied!'; b.style.background='#107C10'
      setTimeout(()=>{b.textContent='📋 Copy';b.style.background='#0078D4'},2000)
    }catch(e){ta.select();document.execCommand('copy')}
  }
}

function showNetworkRawData(rawText){
  const extracted=_extractNettestData(rawText)

  document.getElementById('joule-modal')?.remove()
  const overlay=document.createElement('div')
  overlay.id='joule-modal'
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box;'
  overlay.onclick=e=>{if(e.target===overlay)overlay.remove()}
  const card=document.createElement('div')
  card.style.cssText='background:#fff;border-radius:4px;width:100%;max-width:860px;max-height:90vh;display:flex;flex-direction:column;box-shadow:0 8px 32px rgba(0,0,0,0.28);'
  const hdr=document.createElement('div')
  hdr.style.cssText='padding:12px 16px;border-bottom:1px solid #EDEBE9;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-shrink:0;'
  hdr.innerHTML=`<span style="font-size:13px;font-weight:600;color:#323130;">📄 Network Test — Raw Data</span><div style="display:flex;gap:8px;"><button id="joule-copy-btn" style="padding:4px 14px;background:#0078D4;color:#fff;border:none;border-radius:2px;font-family:inherit;font-size:12px;cursor:pointer;">📋 Copy</button><button onclick="document.getElementById('joule-modal').remove()" style="padding:4px 10px;background:#F3F2F1;border:1px solid #EDEBE9;border-radius:2px;font-family:inherit;font-size:12px;cursor:pointer;">✕ Close</button></div>`
  const body=document.createElement('div')
  body.style.cssText='padding:12px 16px;flex:1;overflow:auto;min-height:0;'
  const ta=document.createElement('textarea')
  ta.value=extracted
  ta.readOnly=true
  ta.style.cssText='width:100%;height:100%;min-height:420px;box-sizing:border-box;font-family:Consolas,monospace;font-size:11px;line-height:1.5;border:1px solid #EDEBE9;padding:10px;resize:none;color:#323130;outline:none;'
  body.appendChild(ta)
  card.appendChild(hdr); card.appendChild(body)
  overlay.appendChild(card); document.body.appendChild(overlay)
  ta.focus(); ta.select()
  document.getElementById('joule-copy-btn').onclick=async()=>{
    try{
      await navigator.clipboard.writeText(extracted)
      const b=document.getElementById('joule-copy-btn')
      b.textContent='✓ Copied!'; b.style.background='#107C10'
      setTimeout(()=>{b.textContent='📋 Copy';b.style.background='#0078D4'},2000)
    }catch(e){ta.select();document.execCommand('copy')}
  }
}

function showConfigCopyModal(dbName, text){
  document.getElementById('joule-modal')?.remove()
  const overlay=document.createElement('div')
  overlay.id='joule-modal'
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box;'
  overlay.onclick=e=>{if(e.target===overlay)overlay.remove()}
  const card=document.createElement('div')
  card.style.cssText='background:#fff;border-radius:4px;width:100%;max-width:920px;max-height:90vh;display:flex;flex-direction:column;box-shadow:0 8px 32px rgba(0,0,0,0.28);'
  const hdr=document.createElement('div')
  hdr.style.cssText='padding:12px 16px;border-bottom:1px solid #EDEBE9;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-shrink:0;'
  hdr.innerHTML=`<span style="font-size:13px;font-weight:600;color:#323130;">⚙️ HANA Configuration — ${escHtml(dbName)}</span><div style="display:flex;gap:8px;"><button id="joule-copy-btn" style="padding:4px 14px;background:#0078D4;color:#fff;border:none;border-radius:2px;font-family:inherit;font-size:12px;cursor:pointer;">📋 Copy</button><button onclick="document.getElementById('joule-modal').remove()" style="padding:4px 10px;background:#F3F2F1;border:1px solid #EDEBE9;border-radius:2px;font-family:inherit;font-size:12px;cursor:pointer;">✕ Close</button></div>`
  const body=document.createElement('div')
  body.style.cssText='padding:12px 16px;flex:1;overflow:auto;min-height:0;'
  const ta=document.createElement('textarea')
  ta.value=text; ta.readOnly=true
  ta.style.cssText='width:100%;height:100%;min-height:420px;box-sizing:border-box;font-family:Consolas,monospace;font-size:11px;line-height:1.5;border:1px solid #EDEBE9;padding:10px;resize:none;color:#323130;outline:none;'
  body.appendChild(ta); card.appendChild(hdr); card.appendChild(body)
  overlay.appendChild(card); document.body.appendChild(overlay)
  ta.focus(); ta.select()
  document.getElementById('joule-copy-btn').onclick=async()=>{
    try{
      await navigator.clipboard.writeText(text)
      const b=document.getElementById('joule-copy-btn')
      b.textContent='✓ Copied!'; b.style.background='#107C10'
      setTimeout(()=>{b.textContent='📋 Copy';b.style.background='#0078D4'},2000)
    }catch(e){ta.select();document.execCommand('copy')}
  }
}

async function hsiConfigShowCopyModal(sid, tabId, dbName){
  const s=sess(sid)
  if(!s?.hsiConfigData) return
  const db=s.hsiConfigData.databases.find(d=>d.name===dbName)
  if(!db) return
  const iniTexts=[]
  for(const {name,handle,content} of db.iniHandles){
    try{const text=content!==undefined?content:await(await handle.getFile()).text();iniTexts.push({name,text})}catch(e){}
  }
  showConfigCopyModal(dbName, '# '+dbName+'\n\n'+iniTexts.map(({name,text})=>'## '+name+'\n\n'+text).join('\n\n'))
}

async function configShowCopyModal(){
  const s=activeSess()
  if(!s) return
  const dbName=(s.configFileHandles[0]?.tenant)||'SYSTEMDB'
  const iniTexts=[]
  for(const {name,handle,content} of s.configFileHandles){
    try{const text=content!==undefined?content:await(await handle.getFile()).text();iniTexts.push({name,text})}catch(e){}
  }
  showConfigCopyModal(dbName, '# '+dbName+'\n\n'+iniTexts.map(({name,text})=>'## '+name+'\n\n'+text).join('\n\n'))
}

// ── AI Prompt placeholder engine ──────────────────────────────────────────

function getHanaVersion(s){
  if(s.hsiMeta?.hanaVersion) return s.hsiMeta.hanaVersion
  const topo=s.topoData||s.childFsid?.topoData
  return topo?.hosts?.[0]?.machineMetadata?.['build_version']||topo?.hanaVersion||s._vhVersion||s.childFsid?._vhVersion||null
}

function getOsVersion(s){
  if(s.hsiMeta?.osVersion) return s.hsiMeta.osVersion
  const topo=s.topoData||s.childFsid?.topoData
  const h=topo?.hosts?.[0]?.machineMetadata
  if(!h) return null
  return [h['os_name'],h['os_kernel_version']].filter(Boolean).join(' / ')
}

async function _getConfigRawText(s,dbName){
  if(s.hsiConfigData){
    const db=s.hsiConfigData.databases.find(d=>d.name===dbName)
    if(!db) return null
    const parts=[]
    for(const {name,handle,content} of db.iniHandles){
      try{const text=content!==undefined?content:await(await handle.getFile()).text();parts.push('## '+name+'\n\n'+text)}catch(e){}
    }
    return '# '+dbName+'\n\n'+parts.join('\n\n')
  }
  if(s.configFileHandles){
    const inferred=s.configFileHandles[0]?.tenant||'SYSTEMDB'
    if(inferred!==dbName) return null
    const parts=[]
    for(const {name,handle,content} of s.configFileHandles){
      try{const text=content!==undefined?content:await(await handle.getFile()).text();parts.push('## '+name+'\n\n'+text)}catch(e){}
    }
    return '# '+dbName+'\n\n'+parts.join('\n\n')
  }
  if(s.childFsid) return _getConfigRawText(s.childFsid,dbName)
  return null
}

async function _getAllTenantsConfigText(s){
  if(s.hsiConfigData){
    const tenants=s.hsiConfigData.databases.filter(d=>d.name!=='SYSTEMDB')
    if(!tenants.length) return null
    const blocks=[]
    for(const db of tenants){const t=await _getConfigRawText(s,db.name);if(t)blocks.push(t)}
    return blocks.join('\n\n') || null
  }
  if(s.configFileHandles){
    const tn=s.configFileHandles[0]?.tenant
    if(!tn||tn==='SYSTEMDB') return null
    return _getConfigRawText(s,tn)
  }
  if(s.childFsid) return _getAllTenantsConfigText(s.childFsid)
  return null
}

async function resolvePromptPlaceholders(text,s){
  const na=(name)=>'['+name+': not available]'
  // Simple scalar placeholders first
  if(/<HANA Database version>/i.test(text)){
    text=text.replace(/<HANA Database version>/gi, getHanaVersion(s)||na('HANA Database version'))
  }
  if(/<OS version>/i.test(text)){
    text=text.replace(/<OS version>/gi, getOsVersion(s)||na('OS version'))
  }
  // Config: TENANTS before DB_xxx to avoid partial match
  if(/<HANA Configuration TENANTS>/i.test(text)){
    const cfg=await _getAllTenantsConfigText(s)||na('HANA Configuration TENANTS')
    text=text.replace(/<HANA Configuration TENANTS>/gi, cfg)
  }
  if(/<HANA Configuration SYSTEMDB>/i.test(text)){
    const cfg=await _getConfigRawText(s,'SYSTEMDB')||na('HANA Configuration SYSTEMDB')
    text=text.replace(/<HANA Configuration SYSTEMDB>/gi, cfg)
  }
  // Dynamic DB_xxx placeholders
  const dbRe=/<HANA Configuration (DB_[^>]+)>/gi
  let m
  while((m=dbRe.exec(text))!==null){
    const dbName=m[1]
    const cfg=await _getConfigRawText(s,dbName)||na('HANA Configuration '+dbName)
    text=text.replace(new RegExp('<HANA Configuration '+dbName.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'>','gi'),cfg)
    dbRe.lastIndex=0 // reset after string mutation
  }
  if(/<NETTEST raw data>/i.test(text)){
    if(!s._nettestRawText){
      // Lazy load: scan hsiDynGroups for the network_test file
      outer:
      for(const grp of (s.hsiDynGroups||[])){
        for(const dt of (grp.tabs||[])){
          const fname=(dt.file||dt.handle?.name||'').toLowerCase()
          if(fname.includes('network_test')&&dt.handle){
            try{ const f=await dt.handle.getFile(); const raw=await f.text(); if(raw) s._nettestRawText=_extractNettestData(raw) }catch(e){}
            break outer
          }
        }
      }
    }
    text=text.replace(/<NETTEST raw data>/gi, s._nettestRawText||na('NETTEST raw data'))
  }
  return text
}

async function runAiPrompt(sid,promptId){
  const s=sess(sid)
  if(!s) return
  const pmt=(window._hanaLensSettings.aiPrompts||[]).find(p=>p.id===promptId)
  if(!pmt) return
  const resolved=await resolvePromptPlaceholders(pmt.text||'',s)
  showAiPromptModal(pmt.title,resolved,pmt.information||'')
}

function showAiPromptModal(title,text,information){
  document.getElementById('joule-modal')?.remove()
  const overlay=document.createElement('div')
  overlay.id='joule-modal'
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box;'
  overlay.onclick=e=>{if(e.target===overlay)overlay.remove()}
  const card=document.createElement('div')
  card.style.cssText='background:#fff;border-radius:4px;width:100%;max-width:920px;max-height:90vh;display:flex;flex-direction:column;box-shadow:0 8px 32px rgba(0,0,0,0.28);'
  const hdr=document.createElement('div')
  hdr.style.cssText='padding:12px 16px;border-bottom:1px solid #EDEBE9;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-shrink:0;'
  hdr.innerHTML=`<span style="font-size:13px;font-weight:600;color:#323130;">🤖 ${escHtml(title)}</span><div style="display:flex;gap:8px;"><button id="joule-copy-btn" style="padding:4px 14px;background:#0078D4;color:#fff;border:none;border-radius:2px;font-family:inherit;font-size:12px;cursor:pointer;">📋 Copy</button><button onclick="document.getElementById('joule-modal').remove()" style="padding:4px 10px;background:#F3F2F1;border:1px solid #EDEBE9;border-radius:2px;font-family:inherit;font-size:12px;cursor:pointer;">✕ Close</button></div>`
  const body=document.createElement('div')
  body.style.cssText='padding:12px 16px;flex:1;overflow:auto;min-height:0;display:flex;flex-direction:column;gap:8px;'
  if(information){
    const infoLbl=document.createElement('div')
    infoLbl.style.cssText='font-size:11px;font-weight:600;color:#605E5C;'
    infoLbl.textContent='Information'
    const infoDiv=document.createElement('div')
    infoDiv.style.cssText='white-space:pre-wrap;font-size:11px;font-family:inherit;line-height:1.5;color:#323130;background:#F3F2F1;border:1px solid #EDEBE9;border-radius:2px;padding:10px;flex-shrink:0;'
    infoDiv.textContent=information
    body.appendChild(infoLbl);body.appendChild(infoDiv)
  }
  const pmtLbl=document.createElement('div')
  pmtLbl.style.cssText='font-size:11px;font-weight:600;color:#605E5C;'
  pmtLbl.textContent='Prompt'
  const ta=document.createElement('textarea')
  ta.value=text;ta.readOnly=true
  ta.style.cssText='width:100%;flex:1;min-height:300px;box-sizing:border-box;font-family:Consolas,monospace;font-size:11px;line-height:1.5;border:1px solid #EDEBE9;padding:10px;resize:none;color:#323130;outline:none;'
  body.appendChild(pmtLbl);body.appendChild(ta);card.appendChild(hdr);card.appendChild(body)
  overlay.appendChild(card);document.body.appendChild(overlay)
  ta.scrollTop=0
  document.getElementById('joule-copy-btn').onclick=async()=>{
    try{
      await navigator.clipboard.writeText(text)
      const b=document.getElementById('joule-copy-btn')
      b.textContent='✓ Copied!';b.style.background='#107C10'
      setTimeout(()=>{b.textContent='📋 Copy';b.style.background='#0078D4'},2000)
    }catch(e){ta.select();document.execCommand('copy')}
  }
}

// ── Time Zone Converter ───────────────────────────────────────────────────
function showTimezoneConverter(){
  let _tzClock
  document.getElementById('joule-modal')?.remove()
  const overlay=document.createElement('div')
  overlay.id='joule-modal'
  overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box;'
  overlay.onclick=e=>{if(e.target===overlay){clearInterval(_tzClock);overlay.remove()}}
  const card=document.createElement('div')
  card.style.cssText='background:#fff;border-radius:4px;width:100%;max-width:800px;max-height:90vh;display:flex;flex-direction:column;box-shadow:0 8px 32px rgba(0,0,0,0.28);'
  const hdr=document.createElement('div')
  hdr.style.cssText='padding:12px 16px;border-bottom:1px solid #EDEBE9;display:flex;align-items:center;justify-content:space-between;flex-shrink:0;'
  hdr.innerHTML=`<span style="font-size:13px;font-weight:600;color:#323130;">🌍 Time Zone Converter</span><div style="display:flex;gap:6px;"><button id="_tz-x2" style="padding:4px 10px;background:#F3F2F1;border:1px solid #EDEBE9;border-radius:2px;font-family:inherit;font-size:12px;cursor:pointer;" title="Double size">⊞ ×2</button><button id="_tz-fs" style="padding:4px 10px;background:#F3F2F1;border:1px solid #EDEBE9;border-radius:2px;font-family:inherit;font-size:12px;cursor:pointer;" title="Toggle fullscreen">⛶</button><button id="_tz-close" style="padding:4px 10px;background:#F3F2F1;border:1px solid #EDEBE9;border-radius:2px;font-family:inherit;font-size:12px;cursor:pointer;">✕ Close</button></div>`
  const body=document.createElement('div')
  body.style.cssText='padding:14px 16px;display:flex;flex-direction:column;gap:12px;overflow:auto;'
  // ── world map (Wikipedia image + polygon fallback + pin overlay) ──────────
  const mapWrap=document.createElement('div')
  mapWrap.style.cssText='position:relative;width:100%;aspect-ratio:2/1;background:#9BC4E2;border-radius:2px;overflow:hidden;'
  const fbCanvas=document.createElement('canvas');fbCanvas.width=760;fbCanvas.height=380
  fbCanvas.style.cssText='position:absolute;inset:0;width:100%;height:100%;'
  const wikiImg=document.createElement('img')
  wikiImg.style.cssText='position:absolute;inset:0;width:100%;height:100%;object-fit:fill;display:none;'
  wikiImg.onload=()=>{wikiImg.style.display='block'}
  wikiImg.onerror=()=>{}
  wikiImg.src='https://upload.wikimedia.org/wikipedia/commons/8/88/World_Time_Zones_Map.png'
  const pinCanvas=document.createElement('canvas');pinCanvas.width=760;pinCanvas.height=380
  pinCanvas.style.cssText='position:absolute;inset:0;width:100%;height:100%;'
  mapWrap.append(fbCanvas,wikiImg,pinCanvas)
  // ── abbreviation lookup ───────────────────────────────────────────────────
  const ABBR={
    'UTC':['UTC'],'GMT':['Etc/GMT'],'UT':['UTC'],
    'CET':['Europe/Berlin'],'CEST':['Europe/Berlin'],'MET':['Europe/Paris'],
    'WET':['Europe/Lisbon'],'WEST':['Europe/Lisbon'],
    'EET':['Europe/Helsinki'],'EEST':['Europe/Helsinki'],
    'MSK':['Europe/Moscow'],'TRT':['Europe/Istanbul'],
    'IST':['Asia/Kolkata','Asia/Jerusalem','Europe/Dublin'],
    'IDT':['Asia/Jerusalem'],
    'CST':['America/Chicago','Asia/Shanghai','America/Havana'],
    'CDT':['America/Chicago'],
    'EST':['America/New_York'],'EDT':['America/New_York'],
    'PST':['America/Los_Angeles'],'PDT':['America/Los_Angeles'],
    'MST':['America/Denver'],'MDT':['America/Denver'],
    'AST':['America/Halifax','Asia/Riyadh'],'ADT':['America/Halifax'],
    'NST':['America/St_Johns'],'NDT':['America/St_Johns'],
    'AKST':['America/Anchorage'],'AKDT':['America/Anchorage'],
    'HST':['Pacific/Honolulu'],
    'BRT':['America/Sao_Paulo'],'BRST':['America/Sao_Paulo'],
    'ART':['America/Argentina/Buenos_Aires'],
    'CLT':['America/Santiago'],'CLST':['America/Santiago'],
    'UYT':['America/Montevideo'],
    'BOT':['America/La_Paz'],'PET':['America/Lima'],'COT':['America/Bogota'],
    'VET':['America/Caracas'],'ECT':['America/Guayaquil'],
    'JST':['Asia/Tokyo'],'KST':['Asia/Seoul'],
    'SGT':['Asia/Singapore'],'HKT':['Asia/Hong_Kong'],'PHT':['Asia/Manila'],
    'MYT':['Asia/Kuala_Lumpur'],'WIB':['Asia/Jakarta'],'WITA':['Asia/Makassar'],
    'ICT':['Asia/Bangkok'],'MMT':['Asia/Rangoon'],'BST':['Europe/London','Asia/Dhaka'],
    'BDT':['Asia/Dhaka'],'NPT':['Asia/Kathmandu'],
    'PKT':['Asia/Karachi'],'AFT':['Asia/Kabul'],
    'IRST':['Asia/Tehran'],'IRDT':['Asia/Tehran'],
    'GST':['Asia/Dubai'],
    'EAT':['Africa/Nairobi'],'SAST':['Africa/Johannesburg'],'CAT':['Africa/Harare'],'WAT':['Africa/Lagos'],
    'ACST':['Australia/Darwin'],'ACDT':['Australia/Adelaide'],
    'AEST':['Australia/Sydney'],'AEDT':['Australia/Sydney'],'AWST':['Australia/Perth'],
    'NZST':['Pacific/Auckland'],'NZDT':['Pacific/Auckland'],'FJT':['Pacific/Fiji'],
    'GET':['Asia/Tbilisi'],'AZT':['Asia/Baku'],'AMT':['Asia/Yerevan','America/Manaus'],
    'IRKT':['Asia/Irkutsk'],'YAKT':['Asia/Yakutsk'],'VLAT':['Asia/Vladivostok'],
    'MAGT':['Asia/Magadan'],'PETT':['Asia/Kamchatka'],
    'YEKT':['Europe/Yekaterinburg'],'SAMT':['Europe/Samara'],
    'OMST':['Asia/Omsk'],'KRAT':['Asia/Krasnoyarsk'],'NOVT':['Asia/Novosibirsk'],
    'UZT':['Asia/Tashkent'],'KGT':['Asia/Bishkek'],'ALMT':['Asia/Almaty'],
    'MVT':['Indian/Maldives'],'SCT':['Indian/Mahe'],'MUT':['Indian/Mauritius'],
    'SST':['Pacific/Pago_Pago'],'CHST':['Pacific/Guam'],'PGT':['Pacific/Port_Moresby'],
    'NCT':['Pacific/Noumea'],'TOT':['Pacific/Tongatapu'],'WAST':['Africa/Windhoek']
  }
  const allTzs=Intl.supportedValuesOf('timeZone')
  const browserTz=Intl.DateTimeFormat().resolvedOptions().timeZone
  // ── helpers ───────────────────────────────────────────────────────────────
  function tzOff(tz,date){
    const f=n=>new Intl.DateTimeFormat('en-US',{timeZone:n,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).formatToParts(date)
    const ms=parts=>{const p={};parts.forEach(x=>p[x.type]=x.value);const h=p.hour==='24'?0:+p.hour;return Date.UTC(+p.year,+p.month-1,+p.day,h,+p.minute,+p.second)}
    return(ms(f(tz))-date.getTime())/60000
  }
  function utcOffStr(tz){
    const off=tzOff(tz,new Date()),sign=off>=0?'+':'-',abs=Math.abs(Math.round(off)),h=Math.floor(abs/60),m=abs%60
    return`UTC${sign}${h}${m?':'+String(m).padStart(2,'0'):''}`
  }
  // ── autocomplete combo ────────────────────────────────────────────────────
  function makeCombo(defVal,onSelect){
    const wrap=document.createElement('div');wrap.style.cssText='position:relative;flex:1;min-width:0;'
    const inp=document.createElement('input');inp.type='text';inp.placeholder='Timezone or IST, CET, JST...'
    inp.style.cssText='width:100%;padding:5px 8px;border:1px solid #C8C6C4;border-radius:2px;font-family:inherit;font-size:12px;box-sizing:border-box;'
    inp.value=defVal.replace(/_/g,' ')
    let _sel=defVal
    const lst=document.createElement('div')
    lst.style.cssText='position:absolute;top:100%;left:0;right:0;background:#fff;border:1px solid #EDEBE9;z-index:9999;max-height:200px;overflow-y:auto;display:none;box-shadow:0 4px 8px rgba(0,0,0,0.12);'
    function pick(tz){_sel=tz;inp.value=tz.replace(/_/g,' ');lst.style.display='none';onSelect(tz)}
    function suggest(q){
      lst.innerHTML=''
      if(!q.trim()){lst.style.display='none';return}
      const upper=q.trim().toUpperCase(),rows=[]
      if(ABBR[upper]){for(const tz of ABBR[upper])rows.push({tz,note:upper})}
      else{const ql=q.trim().toLowerCase();for(const tz of allTzs){if(rows.find(r=>r.tz===tz))continue;if(tz.toLowerCase().replace(/_/g,' ').includes(ql))rows.push({tz});if(rows.length>=10)break}}
      if(!rows.length){lst.style.display='none';return}
      for(const r of rows){
        const d=document.createElement('div')
        d.style.cssText='padding:5px 10px;cursor:pointer;font-size:12px;display:flex;justify-content:space-between;gap:8px;'
        const off=utcOffStr(r.tz)
        d.innerHTML=`<span>${escHtml(r.tz.replace(/_/g,' '))}${r.note?` <span style="color:#0078D4;font-weight:600;">[${escHtml(r.note)}]</span>`:''}</span><span style="color:#A19F9D;font-size:11px;flex-shrink:0;">${off}</span>`
        d.onmouseenter=()=>d.style.background='#F3F2F1'
        d.onmouseleave=()=>d.style.background=''
        d.onmousedown=e=>{e.preventDefault();pick(r.tz)}
        lst.appendChild(d)
      }
      lst.style.display='block'
      // flip up if not enough space below
      const r2=inp.getBoundingClientRect(),spaceBelow=window.innerHeight-r2.bottom,lstH=Math.min(rows.length*32,200)
      if(spaceBelow<lstH+8&&r2.top>lstH+8){
        lst.style.top='auto';lst.style.bottom='100%'
      }else{
        lst.style.top='100%';lst.style.bottom='auto'
      }
    }
    inp.oninput=()=>suggest(inp.value)
    inp.onfocus=()=>{if(inp.value)suggest(inp.value)}
    inp.onblur=()=>setTimeout(()=>{lst.style.display='none';if(_sel)inp.value=_sel.replace(/_/g,' ')},160)
    inp.onkeydown=e=>{
      if(e.key==='Escape'){lst.style.display='none';inp.value=_sel.replace(/_/g,' ')}
      if(e.key==='Enter'){const f=lst.querySelector('div');if(f)f.onmousedown({preventDefault:()=>{}})}
    }
    wrap.append(inp,lst)
    return{el:wrap,getValue:()=>_sel}
  }
  // ── rows ──────────────────────────────────────────────────────────────────
  function mkRow(dotColor,labelText){
    const r=document.createElement('div');r.style.cssText='display:flex;align-items:center;gap:10px;'
    const lbl=document.createElement('div');lbl.style.cssText=`font-size:12px;font-weight:600;color:${dotColor};white-space:nowrap;min-width:140px;display:flex;align-items:center;gap:6px;`
    lbl.innerHTML=`<span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${dotColor};flex-shrink:0;"></span>${labelText}`
    return{r,lbl}
  }
  const{r:myRow,lbl:myLbl}=mkRow('#0078D4','My Timezone')
  const myCombo=makeCombo(browserTz,()=>update())
  const myTimeEl=document.createElement('span');myTimeEl.style.cssText='font-size:12px;color:#605E5C;font-family:Consolas,monospace;white-space:nowrap;'
  myRow.append(myLbl,myCombo.el,myTimeEl)
  const{r:custRow,lbl:custLbl}=mkRow('#C50F1F','Customer Time')
  const custDtIn=document.createElement('input');custDtIn.type='datetime-local'
  custDtIn.style.cssText='padding:5px 8px;border:1px solid #C8C6C4;border-radius:2px;font-family:inherit;font-size:12px;'
  const custCombo=makeCombo('UTC',()=>update())
  custRow.append(custLbl,custDtIn,custCombo.el)
  const utcRow=document.createElement('div')
  utcRow.style.cssText='display:flex;align-items:center;gap:12px;background:#F3F2F1;border:1px solid #EDEBE9;border-radius:2px;padding:8px 12px;flex-wrap:wrap;'
  const utcLbl=document.createElement('div');utcLbl.style.cssText='font-size:11px;font-weight:600;color:#605E5C;text-transform:uppercase;letter-spacing:0.5px;'
  utcLbl.textContent='UTC'
  const utcValEl=document.createElement('span');utcValEl.style.cssText='font-size:14px;font-weight:600;color:#323130;font-family:Consolas,monospace;'
  utcValEl.textContent='—'
  const myEquivEl=document.createElement('span');myEquivEl.style.cssText='font-size:12px;color:#605E5C;font-family:Consolas,monospace;'
  utcRow.append(utcLbl,utcValEl,myEquivEl)
  const tl=document.createElement('div')
  body.append(mapWrap,myRow,custRow,utcRow,tl)
  card.append(hdr,body);overlay.appendChild(card);document.body.appendChild(overlay)
  document.getElementById('_tz-close').onclick=()=>{clearInterval(_tzClock);overlay.remove()}
  // 0=normal 1=x2 2=fullscreen
  let _tzSz=0
  function applyTzSize(){
    const fsBtn=document.getElementById('_tz-fs'),x2Btn=document.getElementById('_tz-x2')
    if(_tzSz===2){
      overlay.style.padding='0'
      card.style.cssText='background:#fff;width:100%;height:100%;max-width:100%;max-height:100%;border-radius:0;display:flex;flex-direction:column;box-shadow:none;'
      body.style.flex='1';body.style.overflow='visible';body.style.display='flex';body.style.flexDirection='column'
      mapWrap.style.flex='1';mapWrap.style.minHeight='0';mapWrap.style.aspectRatio='unset'
      fsBtn.title='Exit fullscreen';x2Btn.style.opacity='0.4'
    } else if(_tzSz===1){
      const vw=window.innerWidth,vh=window.innerHeight
      const sw=Math.min(1600,Math.round(vw*0.96)),sh=Math.min(Math.round(vh*0.95),1200)
      overlay.style.padding='12px'
      card.style.cssText=`background:#fff;width:100%;max-width:${sw}px;max-height:${sh}px;height:'';border-radius:4px;display:flex;flex-direction:column;box-shadow:0 8px 32px rgba(0,0,0,0.28);`
      body.style.flex='';body.style.overflow='auto';body.style.display='flex';body.style.flexDirection='column'
      mapWrap.style.flex='';mapWrap.style.minHeight='';mapWrap.style.aspectRatio='2/1'
      fsBtn.title='Toggle fullscreen';x2Btn.style.opacity='1';x2Btn.style.fontWeight='600'
    } else {
      overlay.style.padding='24px'
      card.style.cssText='background:#fff;width:100%;max-width:800px;max-height:90vh;height:\'\';border-radius:4px;display:flex;flex-direction:column;box-shadow:0 8px 32px rgba(0,0,0,0.28);'
      body.style.flex='';body.style.overflow='auto';body.style.display='flex';body.style.flexDirection='column'
      mapWrap.style.flex='';mapWrap.style.minHeight='';mapWrap.style.aspectRatio='2/1'
      fsBtn.title='Toggle fullscreen';x2Btn.style.opacity='1';x2Btn.style.fontWeight='400'
    }
  }
  document.getElementById('_tz-x2').onclick=()=>{_tzSz=_tzSz===1?0:(_tzSz===2?1:1);applyTzSize()}
  document.getElementById('_tz-fs').onclick=()=>{_tzSz=_tzSz===2?0:2;applyTzSize()}
  // ── world map drawing ─────────────────────────────────────────────────────
  const TZ_COORDS={
    'Pacific/Auckland':[-36.9,174.8],'Pacific/Fiji':[-18.1,178.4],'Pacific/Honolulu':[21.3,-157.8],'Pacific/Guam':[13.5,144.8],'Pacific/Tahiti':[-17.5,-149.6],'Pacific/Port_Moresby':[-9.4,147.2],'Pacific/Noumea':[-22.3,166.5],'Pacific/Tarawa':[1.4,173.0],
    'Australia/Sydney':[-33.9,151.2],'Australia/Melbourne':[-37.8,145.0],'Australia/Brisbane':[-27.5,153.0],'Australia/Adelaide':[-34.9,138.6],'Australia/Perth':[-31.9,115.9],'Australia/Darwin':[-12.5,130.8],
    'Asia/Tokyo':[35.7,139.7],'Asia/Seoul':[37.6,127.0],'Asia/Shanghai':[31.2,121.5],'Asia/Hong_Kong':[22.3,114.2],'Asia/Taipei':[25.0,121.5],'Asia/Manila':[14.6,121.0],'Asia/Singapore':[1.3,103.8],'Asia/Bangkok':[13.8,100.5],'Asia/Jakarta':[-6.2,106.8],'Asia/Ho_Chi_Minh':[10.8,106.7],'Asia/Dhaka':[23.7,90.4],'Asia/Kolkata':[22.6,88.4],'Asia/Colombo':[6.9,79.9],'Asia/Kathmandu':[27.7,85.3],'Asia/Karachi':[24.9,67.1],'Asia/Kabul':[34.5,69.2],'Asia/Tashkent':[41.3,69.3],'Asia/Almaty':[43.3,76.9],'Asia/Novosibirsk':[54.9,82.9],'Asia/Krasnoyarsk':[56.0,92.9],'Asia/Irkutsk':[52.3,104.3],'Asia/Yakutsk':[62.0,129.7],'Asia/Vladivostok':[43.1,131.9],'Asia/Magadan':[59.6,150.8],'Asia/Tehran':[35.7,51.4],'Asia/Dubai':[25.2,55.3],'Asia/Riyadh':[24.7,46.7],'Asia/Jerusalem':[31.8,35.2],'Asia/Beirut':[33.9,35.5],'Asia/Baghdad':[33.3,44.4],'Asia/Yerevan':[40.2,44.5],'Asia/Tbilisi':[41.7,44.8],'Asia/Baku':[40.4,49.9],'Asia/Ulaanbaatar':[47.9,106.9],'Asia/Nicosia':[35.2,33.4],'Asia/Rangoon':[16.9,96.2],'Asia/Yangon':[16.9,96.2],'Asia/Phnom_Penh':[11.6,104.9],'Asia/Vientiane':[18.0,102.6],'Asia/Brunei':[4.9,114.9],'Asia/Makassar':[-5.1,119.4],'Asia/Dili':[-8.6,125.6],'Asia/Kamchatka':[53.1,158.7],'Asia/Ashgabat':[37.9,58.4],'Asia/Dushanbe':[38.6,68.8],'Asia/Bishkek':[42.9,74.6],'Asia/Yekaterinburg':[56.9,60.6],'Asia/Omsk':[55.0,73.4],
    'Europe/Moscow':[55.8,37.6],'Europe/Minsk':[53.9,27.6],'Europe/Kiev':[50.5,30.5],'Europe/Kyiv':[50.5,30.5],'Europe/Bucharest':[44.4,26.1],'Europe/Sofia':[42.7,23.3],'Europe/Athens':[38.0,23.7],'Europe/Istanbul':[41.0,28.9],'Europe/Helsinki':[60.2,25.0],'Europe/Tallinn':[59.4,24.8],'Europe/Riga':[56.9,24.1],'Europe/Vilnius':[54.7,25.3],'Europe/Warsaw':[52.2,21.0],'Europe/Prague':[50.1,14.4],'Europe/Budapest':[47.5,19.0],'Europe/Vienna':[48.2,16.4],'Europe/Bratislava':[48.1,17.1],'Europe/Zagreb':[45.8,16.0],'Europe/Belgrade':[44.8,20.5],'Europe/Berlin':[52.5,13.4],'Europe/Amsterdam':[52.4,4.9],'Europe/Brussels':[50.9,4.4],'Europe/Paris':[48.9,2.4],'Europe/Zurich':[47.4,8.6],'Europe/Rome':[41.9,12.5],'Europe/Madrid':[40.4,-3.7],'Europe/Lisbon':[38.7,-9.1],'Europe/London':[51.5,-0.1],'Europe/Dublin':[53.3,-6.3],'Europe/Oslo':[59.9,10.7],'Europe/Stockholm':[59.3,18.1],'Europe/Copenhagen':[55.7,12.6],'Europe/Reykjavik':[64.1,-21.9],'Europe/Kaliningrad':[54.7,20.5],'Europe/Volgograd':[48.7,44.5],'Europe/Yekaterinburg':[56.9,60.6],'Europe/Samara':[53.2,50.2],'Europe/Nicosia':[35.2,33.4],'Europe/Chisinau':[47.0,28.9],'Europe/Luxembourg':[49.6,6.1],'Europe/Ufa':[54.7,55.9],
    'Africa/Cairo':[30.1,31.3],'Africa/Nairobi':[-1.3,36.8],'Africa/Johannesburg':[-26.2,28.0],'Africa/Lagos':[6.5,3.4],'Africa/Accra':[5.6,-0.2],'Africa/Dakar':[14.7,-17.4],'Africa/Casablanca':[33.6,-7.6],'Africa/Tunis':[36.8,10.2],'Africa/Tripoli':[32.9,13.2],'Africa/Algiers':[36.7,3.0],'Africa/Addis_Ababa':[9.0,38.7],'Africa/Dar_es_Salaam':[-6.8,39.3],'Africa/Kampala':[0.3,32.6],'Africa/Harare':[-17.8,31.1],'Africa/Lusaka':[-15.4,28.3],'Africa/Maputo':[-25.9,32.6],'Africa/Kinshasa':[-4.3,15.3],'Africa/Khartoum':[15.6,32.5],'Africa/Mogadishu':[2.0,45.3],'Africa/Antananarivo':[-18.9,47.5],'Africa/Windhoek':[-22.6,17.1],'Africa/Luanda':[-8.8,13.2],'Africa/Ndjamena':[12.1,15.0],
    'Atlantic/Azores':[37.7,-25.7],'Atlantic/Cape_Verde':[15.0,-23.5],'Atlantic/Canary':[28.1,-15.4],'Atlantic/Stanley':[-51.7,-57.9],
    'Indian/Maldives':[4.2,73.5],'Indian/Mauritius':[-20.2,57.5],'Indian/Reunion':[-21.1,55.5],'Indian/Mahe':[-4.7,55.5],
    'America/Godthab':[64.2,-51.7],'America/Nuuk':[64.2,-51.7],'America/Halifax':[44.7,-63.6],'America/New_York':[40.7,-74.0],'America/Toronto':[43.7,-79.4],'America/Chicago':[41.9,-87.6],'America/Winnipeg':[49.9,-97.1],'America/Denver':[39.7,-104.9],'America/Phoenix':[33.4,-112.1],'America/Los_Angeles':[34.1,-118.2],'America/Vancouver':[49.3,-123.1],'America/Anchorage':[61.2,-149.9],'America/Mexico_City':[19.4,-99.1],'America/Monterrey':[25.7,-100.3],'America/Tijuana':[32.5,-117.0],'America/Bogota':[4.7,-74.1],'America/Lima':[-12.0,-77.0],'America/Santiago':[-33.5,-70.7],'America/Buenos_Aires':[-34.6,-58.4],'America/Argentina/Buenos_Aires':[-34.6,-58.4],'America/Sao_Paulo':[-23.5,-46.6],'America/Manaus':[-3.1,-60.0],'America/Caracas':[10.5,-66.9],'America/Havana':[23.1,-82.4],'America/Panama':[9.0,-79.5],'America/Tegucigalpa':[14.1,-87.2],'America/Guatemala':[14.6,-90.5],'America/Costa_Rica':[9.9,-84.1],'America/Nassau':[25.1,-77.4],'America/Puerto_Rico':[18.4,-66.1],'America/Montevideo':[-34.9,-56.2],'America/Asuncion':[-25.3,-57.6],'America/La_Paz':[-16.5,-68.1],'America/Guayaquil':[-2.2,-79.9],'America/St_Johns':[47.6,-52.7],'America/Barbados':[13.1,-59.6],'America/Port-au-Prince':[18.5,-72.3],'America/Santo_Domingo':[18.5,-70.0],'America/Jamaica':[18.0,-76.8],'America/Trinidad':[10.7,-61.5],'America/Recife':[-8.0,-35.0],'America/Fortaleza':[-3.7,-38.5],'America/Belem':[-1.5,-48.5],'America/Campo_Grande':[-20.5,-54.6],'America/Rio_Branco':[-9.9,-68.0],'America/Yellowknife':[62.4,-114.4],'America/Edmonton':[53.5,-113.5],'America/Regina':[50.5,-104.6],'America/Whitehorse':[60.7,-135.1],'America/Dawson_Creek':[55.8,-120.2],'America/Cambridge_Bay':[69.1,-105.0],'America/Iqaluit':[63.7,-68.5],'America/Moncton':[46.1,-64.8],'America/Adak':[51.9,-176.6],
    'UTC':[51.5,-0.1],'Etc/UTC':[51.5,-0.1],'Etc/GMT':[51.5,-0.1],'Etc/GMT+0':[51.5,-0.1],'Etc/GMT+1':[30,-15],'Etc/GMT+2':[30,-30],'Etc/GMT+3':[20,-45],'Etc/GMT+4':[15,-60],'Etc/GMT+5':[10,-75],'Etc/GMT+6':[10,-90],'Etc/GMT+7':[10,-105],'Etc/GMT+8':[10,-120],'Etc/GMT+9':[10,-135],'Etc/GMT+10':[10,-150],'Etc/GMT+11':[0,-165],'Etc/GMT+12':[0,-180],'Etc/GMT-1':[30,15],'Etc/GMT-2':[30,30],'Etc/GMT-3':[20,45],'Etc/GMT-4':[15,60],'Etc/GMT-5':[10,75],'Etc/GMT-6':[10,90],'Etc/GMT-7':[10,105],'Etc/GMT-8':[10,120],'Etc/GMT-9':[10,135],'Etc/GMT-10':[10,150],'Etc/GMT-11':[0,165],'Etc/GMT-12':[0,180]
  }
  function tzCoords(tz){
    if(TZ_COORDS[tz])return TZ_COORDS[tz]
    const reg=tz.split('/')[0]
    return{'Europe':[50,10],'America':[40,-90],'Asia':[35,100],'Africa':[0,25],'Pacific':[0,160],'Australia':[-25,135],'Atlantic':[30,-30],'Indian':[-20,70],'US':[38,-97],'Canada':[55,-100]}[reg]||[0,0]
  }
  const LAND=[
    [[-168,72],[-152,72],[-140,60],[-136,56],[-126,50],[-124,46],[-124,32],[-116,22],[-106,22],[-92,20],[-84,8],[-82,10],[-84,24],[-80,26],[-80,32],[-74,44],[-66,44],[-52,46],[-54,52],[-58,68],[-62,74],[-92,72]],
    [[-44,60],[-24,62],[-20,70],[-18,76],[-28,78],[-44,80],[-52,76],[-58,72],[-58,68]],
    [[-80,10],[-74,12],[-62,10],[-52,4],[-52,0],[-38,-8],[-34,-24],[-44,-28],[-52,-34],[-58,-52],[-68,-56],[-74,-44],[-80,-28],[-82,-4]],
    [[-10,36],[0,36],[14,38],[28,40],[32,46],[30,60],[24,64],[28,72],[8,72],[0,60],[-8,56],[-10,44]],
    [[-18,16],[10,38],[30,32],[52,12],[44,0],[36,-12],[28,-36],[18,-36],[14,-28],[0,-4],[-18,-36]],
    [[28,36],[28,42],[60,72],[140,72],[168,72],[168,54],[142,46],[130,32],[120,20],[106,2],[100,-8],[88,22],[80,8],[68,8],[60,22],[48,36],[28,36]],
    [[130,32],[142,34],[142,42],[134,42]],
    [[114,-22],[136,-12],[138,-14],[154,-24],[152,-38],[142,-40],[130,-34],[114,-34]],
    [[170,-44],[174,-38],[178,-38],[178,-44],[172,-48]],
    [[-180,-68],[180,-68],[180,-90],[-180,-90]]
  ]
  function drawFallback(c){
    const W=c.width,H=c.height,ctx=c.getContext('2d')
    const xy=(lon,lat)=>[(lon+180)/360*W,(90-lat)/180*H]
    const g=ctx.createLinearGradient(0,0,0,H);g.addColorStop(0,'#9BC4E2');g.addColorStop(1,'#B8D4EC')
    ctx.fillStyle=g;ctx.fillRect(0,0,W,H)
    ctx.strokeStyle='rgba(255,255,255,0.18)';ctx.lineWidth=0.5
    for(let l=-180;l<=180;l+=30){ctx.beginPath();const[x]=xy(l,0);ctx.moveTo(x,0);ctx.lineTo(x,H);ctx.stroke()}
    for(let l=-60;l<=60;l+=30){ctx.beginPath();const[,y]=xy(0,l);ctx.moveTo(0,y);ctx.lineTo(W,y);ctx.stroke()}
    ctx.strokeStyle='rgba(255,255,255,0.4)';ctx.lineWidth=1;ctx.setLineDash([4,4])
    ctx.beginPath();const[,ey]=xy(0,0);ctx.moveTo(0,ey);ctx.lineTo(W,ey);ctx.stroke();ctx.setLineDash([])
    ctx.fillStyle='#D6C89A';ctx.strokeStyle='#B4A07A';ctx.lineWidth=0.7
    for(const p of LAND){
      ctx.beginPath();const[x0,y0]=xy(p[0][0],p[0][1]);ctx.moveTo(x0,y0)
      for(let i=1;i<p.length;i++){const[x,y]=xy(p[i][0],p[i][1]);ctx.lineTo(x,y)}
      ctx.closePath();ctx.fill();ctx.stroke()
    }
  }
  function drawPins(pins){
    const W=pinCanvas.width,H=pinCanvas.height,ctx=pinCanvas.getContext('2d')
    ctx.clearRect(0,0,W,H)
    const xy=(lon,lat)=>[(lon+180)/360*W,(90-lat)/180*H]
    for(const p of pins){
      if(!p)continue
      const[lat,lon]=p.c,[x,y]=xy(lon,lat)
      ctx.beginPath();ctx.arc(x,y+1.5,8,0,2*Math.PI);ctx.fillStyle='rgba(0,0,0,0.25)';ctx.fill()
      ctx.beginPath();ctx.arc(x,y,8,0,2*Math.PI);ctx.fillStyle=p.color;ctx.fill();ctx.strokeStyle='#fff';ctx.lineWidth=1.5;ctx.stroke()
      ctx.fillStyle='#fff';ctx.font='bold 8px sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(p.i,x,y)
      ctx.textAlign='left';ctx.textBaseline='alphabetic'
    }
  }
  drawFallback(fbCanvas)
  // ── conversion + update ───────────────────────────────────────────────────
  function toUTC(dtStr,tz){
    if(!dtStr||!tz)return null
    const[d,t]=dtStr.split('T'),[y,mo,dd]=d.split('-').map(Number),[h,mi]=(t||'00:00').split(':').map(Number)
    const ref=new Date(Date.UTC(y,mo-1,dd,h,mi,0))
    return new Date(ref.getTime()-tzOff(tz,ref)*60000)
  }
  function fmt(date,tz){
    if(!date||isNaN(date))return ''
    return new Intl.DateTimeFormat('sv-SE',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'}).format(date)
  }
  function update(){
    const myTz=myCombo.getValue(),custTz=custCombo.getValue(),dtVal=custDtIn.value
    myTimeEl.textContent=fmt(new Date(),myTz)
    drawPins([{c:tzCoords(myTz),color:'#0078D4',i:'ME'},{c:tzCoords(custTz),color:'#C50F1F',i:'CX'}])
    if(dtVal){
      const utc=toUTC(dtVal,custTz)
      if(utc&&!isNaN(utc)){
        utcValEl.textContent=utc.toISOString().replace('T',' ').replace('.000Z',' UTC')
        myEquivEl.textContent='→ '+myTz.replace(/_/g,' ')+': '+fmt(utc,myTz)
      }else{utcValEl.textContent='—';myEquivEl.textContent=''}
    }else{utcValEl.textContent='—';myEquivEl.textContent=''}
    buildTimeline()
  }
  function buildTimeline(){
    tl.innerHTML=''
    const myTz=myCombo.getValue(),custTz=custCombo.getValue(),dtVal=custDtIn.value
    if(!myTz||!custTz)return
    // midnight of the customer's selected day (or today) in customer tz
    let baseUTC
    if(dtVal){
      const[dp]=dtVal.split('T'),[y,mo,dd]=dp.split('-').map(Number)
      const ref=new Date(Date.UTC(y,mo-1,dd,0,0,0))
      baseUTC=new Date(ref.getTime()-tzOff(custTz,ref)*60000)
    }else{
      const now=new Date(),ds=fmt(now,custTz).split(' ')[0],[y,mo,dd]=ds.split('-').map(Number)
      const ref=new Date(Date.UTC(y,mo-1,dd,0,0,0))
      baseUTC=new Date(ref.getTime()-tzOff(custTz,ref)*60000)
    }
    const selHour=dtVal?parseInt((dtVal.split('T')[1]||'').split(':')[0]||0,10):null
    function hCol(h){return h>=9&&h<=17?'#C3E6CB':h>=7&&h<=8||h>=18&&h<=20?'#E8EDF2':'#C8D0D8'}
    const grid=document.createElement('div')
    grid.style.cssText='display:flex;border:1px solid #EDEBE9;border-radius:2px;overflow:hidden;'
    // label col
    const lc=document.createElement('div')
    lc.style.cssText='flex-shrink:0;width:130px;border-right:1px solid #EDEBE9;background:#F8F8F8;'
    function mkLbl(tz,color,isTop){
      const c=document.createElement('div')
      c.style.cssText=`height:46px;display:flex;flex-direction:column;justify-content:center;padding:0 8px;${isTop?'border-bottom:1px solid #EDEBE9;':''}`
      c.innerHTML=`<span style="font-size:11px;font-weight:600;color:${color};"><span style="width:8px;height:8px;border-radius:50%;background:${color};display:inline-block;margin-right:5px;"></span>${tz.split('/').pop().replace(/_/g,' ')}</span><span style="font-size:10px;color:#A19F9D;">${utcOffStr(tz)}</span>`
      return c
    }
    lc.append(mkLbl(myTz,'#0078D4',true),mkLbl(custTz,'#C50F1F',false))
    grid.appendChild(lc)
    // scrollable hours
    const hw=document.createElement('div')
    hw.style.cssText='display:flex;overflow-x:auto;flex:1;'
    let selCol=null
    for(let h=0;h<24;h++){
      const utcH=new Date(baseUTC.getTime()+h*3600000)
      const myH=parseInt(fmt(utcH,myTz).split(' ')[1].split(':')[0],10)
      const cuH=parseInt(fmt(utcH,custTz).split(' ')[1].split(':')[0],10)
      const isSel=selHour!==null&&cuH===selHour
      const col=document.createElement('div')
      col.style.cssText='flex:0 0 40px;min-width:40px;border-right:1px solid #EDEBE9;'
      function mkCell(hour,isSel,isTop){
        const bg=isSel?'#FFF3CD':hCol(hour)
        const c=document.createElement('div')
        c.style.cssText=`height:46px;display:flex;flex-direction:column;align-items:center;justify-content:center;background:${bg};${isTop?'border-bottom:1px solid #EDEBE9;':''}font-size:12px;${isSel?'font-weight:700;':''}color:#323130;`
        c.innerHTML=`${String(hour).padStart(2,'0')}<span style="font-size:9px;color:#605E5C;margin-top:1px;">${hour<12?'AM':'PM'}</span>`
        return c
      }
      col.append(mkCell(myH,isSel,true),mkCell(cuH,isSel,false))
      if(isSel)selCol=col
      hw.appendChild(col)
    }
    grid.appendChild(hw)
    tl.appendChild(grid)
    // legend
    const leg=document.createElement('div')
    leg.style.cssText='display:flex;gap:12px;margin-top:5px;flex-wrap:wrap;'
    for(const[bg,lbl] of [['#C8D0D8','Night'],['#E8EDF2','Morning / Evening'],['#C3E6CB','Working hours (9–18)'],['#FFF3CD','Selected hour']]){
      const s=document.createElement('span')
      s.style.cssText='display:flex;align-items:center;gap:4px;font-size:10px;color:#605E5C;'
      s.innerHTML=`<span style="width:12px;height:12px;background:${bg};border:1px solid #EDEBE9;border-radius:2px;display:inline-block;"></span>${lbl}`
      leg.appendChild(s)
    }
    tl.appendChild(leg)
    // scroll selected col into view
    if(selCol)setTimeout(()=>selCol.scrollIntoView({behavior:'instant',block:'nearest',inline:'center'}),0)
  }
  custDtIn.oninput=update
  const now=new Date(),pad=n=>String(n).padStart(2,'0')
  custDtIn.value=`${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`
  update()
  _tzClock=setInterval(()=>{if(!document.contains(overlay)){clearInterval(_tzClock);return};myTimeEl.textContent=fmt(new Date(),myCombo.getValue())},1000)
}

// ── HSI file renderer (JS port of bash _render_file) ──────────────────────
// Permissions renderer for new .md format
async function renderMdPermFile(contentArea, txt){
  // Extract ls -lah output from fenced code blocks under ## Captured Filesystemdetails
  // Also capture the _HANA Version: ... | SID: ... | Host: ... | date_ metadata line
  const lines=txt.replace(/\r\n/g,'\n').replace(/\r/g,'\n').split('\n')
  let inSection=false,inCode=false
  const capturedLines=[]
  let hanaVersionLine=''
  for(const line of lines){
    if(/^##\s+Captured Filesystemdetails/i.test(line)){inSection=true;continue}
    if(inSection){
      if(/^##?\s/.test(line)&&!/^###/.test(line)){break}
      if(/^```/.test(line.trim())){inCode=!inCode;continue}
      if(inCode) capturedLines.push(line)
      else if(!hanaVersionLine){
        const m=line.match(/^_HANA Version:\s*(.+?)_\s*$/)
        if(m) hanaVersionLine=m[1].trim()
      }
    }
  }
  const TOP_BTN=`<a href="#hsi-top" style="font-size:0.76em;text-decoration:none;color:#6c757d;padding:2px 8px;border:1px solid #dee2e6;border-radius:12px;white-space:nowrap;flex-shrink:0;" title="Top">▲ TOP</a>`
  const sections=parsePermSections(capturedLines.join('\n'))
  const tocEntries=[],parts=[]
  const versionBadge=hanaVersionLine
    ? `<div style="font-size:10px;color:#605E5C;font-weight:400;margin-top:3px;font-family:Consolas,monospace;">${escHtml(hanaVersionLine)}</div>`
    : ''
  parts.push(`<a id="hsi-top" style="display:block;"></a>`)
  parts.push(`<div class="hsi-perm-split" style="margin-bottom:8px;">
    <div class="hsi-perm-col"><div class="hsi-perm-col-header">Captured Filesystemdetails${versionBadge}</div></div>
    <div class="hsi-perm-col"><div class="hsi-perm-col-header">Comparison of working Filesystemdetails
      <button class="hsi-upload-btn" onclick="hsiPermUpload(this)">&#128196; Load reference file</button>
      <span class="hsi-ref-version-badge"></span>
    </div></div>
  </div>`)
  let idx=0
  for(const sec of sections){
    const anchor=`hsi-perm-${idx++}`
    tocEntries.push(`<li><a href="#${anchor}">${escHtml(sec.path)}</a></li>`)
    parts.push(`<div class="hsi-h4" id="${anchor}">${TOP_BTN} ls -lah ${escHtml(sec.path)}</div>`)
    parts.push(`<div class="hsi-perm-split"><div class="hsi-perm-col"><div class="hsi-log-block">${renderPermContentLines(sec.lines)}</div></div><div class="hsi-perm-col"><div class="hsi-log-block hsi-ref-section" data-ref-path="${escHtml(sec.path)}"><div class="hsi-perm-ref-empty">No reference file loaded.</div></div></div></div>`)
  }
  let out=tocEntries.length?`<div class="hsi-toc"><strong>Contents</strong><button onclick="_hsiCopyContent(this)" style="float:right;font-size:0.72em;color:#6c757d;background:none;border:1px solid #dee2e6;border-radius:4px;padding:1px 8px;cursor:pointer;line-height:1.6;">📋 Copy</button><ul>${tocEntries.join('')}</ul></div>`:''
  contentArea.innerHTML=out+parts.join('\n')
  if(BUNDLED_FS_REFERENCE)applyBundledFsRef(contentArea)
}
function _extractPermVersionLine(text){
  const m=text.match(/_HANA Version:\s*(.+?)_/)
  return m?m[1].trim():''
}
function applyBundledFsRef(container){
  if(!BUNDLED_FS_REFERENCE||!container) return
  const refSections=parsePermSections(BUNDLED_FS_REFERENCE)
  const refMap=new Map(refSections.map(s=>[s.path,s]))
  const refVer=_extractPermVersionLine(BUNDLED_FS_REFERENCE)
  const badge=container.querySelector('.hsi-ref-version-badge')
  if(badge&&refVer) badge.innerHTML=`<div style="font-size:10px;color:#605E5C;font-weight:400;margin-top:3px;font-family:Consolas,monospace;">${escHtml(refVer)}</div>`
  const capturedPaths=new Set()
  container.querySelectorAll('.hsi-ref-section[data-ref-path]').forEach(col=>{
    const path=col.getAttribute('data-ref-path')
    capturedPaths.add(path)
    col.innerHTML=refMap.has(path)
      ?renderPermContentLines(refMap.get(path).lines)
      :'<div class="hsi-perm-ref-empty" style="color:#A19F9D;">Path not in reference file</div>'
  })
  const permArea=container.querySelector('.hsi-perm-area')||container
  refSections.forEach(sec=>{
    if(!capturedPaths.has(sec.path)){
      const wrap=document.createElement('div')
      const secId='perm-ref-only-'+sec.path.replace(/[^a-zA-Z0-9]/g,'-')
      wrap.innerHTML=`<div class="hsi-h4" id="${secId}">${escHtml(sec.path)} <span style="font-size:11px;font-weight:400;color:#A19F9D;">(reference only)</span> <a href="#hsi-top" style="font-size:10px;font-weight:400;color:#0078D4;text-decoration:none;margin-left:8px;">&#9650; TOP</a></div><div class="hsi-perm-split"><div class="hsi-perm-col" style="flex:1;background:#F3F2F1;border-radius:2px;padding:8px 10px;color:#A19F9D;font-size:12px;">Path not in captured file</div><div class="hsi-perm-col hsi-perm-col-ref" style="flex:1;">${renderPermContentLines(sec.lines)}</div></div>`
      permArea.appendChild(wrap)
    }
  })
}

function renderHsiFile(text, filename){
  const lines = text.split('\n').map(l => l.replace(/\r$/, ''))
  if(filename.toLowerCase().includes('permissions')) return renderPermFile(lines)
  const tocEntries = []
  const contentParts = []
  let sectionId = 0
  let inPre = false

  for(const rawLine of lines){
    // Section header: "Something - ex.:HH:MM:SS AM"
    const secM = rawLine.match(/^(.+)\s+-\s+ex\.:.*$/)
    if(secM){
      if(inPre){ contentParts.push('</pre>'); inPre = false }
      const anchor = `hsi-s-${sectionId}`
      tocEntries.push(`<li><a href="#${anchor}">${escHtml(secM[1])}</a></li>`)
      contentParts.push(`<div class="hsi-h4" id="${anchor}"><a class="top-link" href="#hsi-top" style="font-size:0.76em;text-decoration:none;color:#6c757d;padding:2px 8px;border:1px solid #dee2e6;border-radius:12px;white-space:nowrap;flex-shrink:0;" title="Top">▲ TOP</a> ${escHtml(rawLine)}</div>`)
      sectionId++
      continue
    }

    // Transform the line
    const rendered = hsiTransformLine(rawLine)

    // Check for block-level elements that must live outside <pre>
    const isBlock = rendered.isBlock
    const html = rendered.html

    if(isBlock){
      if(inPre){ contentParts.push('</pre>'); inPre = false }
      if(rendered.isWarn) contentParts.push(`<div class="hsi-line-warn">${html}</div>`)
      else if(rendered.isPass) contentParts.push(`<div class="hsi-line-pass">${html}</div>`)
      else contentParts.push(html)
    } else {
      const stripped = rawLine.trim()
      if(!inPre && stripped){
        contentParts.push('<pre class="hsi-pre">')
        inPre = true
      }
      if(inPre){
        if(rendered.isWarn) contentParts.push(`<span class="hsi-line-warn">${html}</span>`)
        else if(rendered.isPass) contentParts.push(`<span class="hsi-line-pass">${html}</span>`)
        else contentParts.push(html)
      }
    }
  }
  if(inPre) contentParts.push('</pre>')

  // anchor for "▲ TOP" links — only used as fallback when no banner is rendered
  let out = '<a id="hsi-top" style="display:block;"></a>'
  if(tocEntries.length){
    out += `<div class="hsi-toc"><strong>Contents</strong><button onclick="_hsiCopyContent(this)" style="float:right;font-size:0.72em;color:#6c757d;background:none;border:1px solid #dee2e6;border-radius:4px;padding:1px 8px;cursor:pointer;line-height:1.6;">📋 Copy</button><ul>${tocEntries.join('')}</ul></div>`
  }
  out += contentParts.join('\n')
  return out
}

// ── Permission file rendering ──────────────────────────────────────────────
function parsePermSections(rawText){
  const sections=[]
  let cur=null
  for(const line of rawText.split('\n').map(l=>l.replace(/\r$/,''))){
    const m=line.match(/^\s*(\|[-\->]*\s+)?ls\s+-lah\s+(.+)$/)
    if(m){
      const path=m[2].trim()
      const depth=path==='/'?0:path.split('/').filter(Boolean).length
      if(depth<=2){ if(cur)sections.push(cur); cur={path,lines:[]} }
      else { if(cur)cur.lines.push(line) }
    } else { if(cur)cur.lines.push(line) }
  }
  if(cur)sections.push(cur)
  return sections
}

function renderPermContentLines(lines){
  let html='',inPre=false
  for(const rawLine of lines){
    const m=rawLine.match(/^\s*(\|[-\->]*\s+)?ls\s+-lah\s+(.+)$/)
    if(m){
      const path=m[2].trim()
      const depth=path==='/'?0:path.split('/').filter(Boolean).length
      if(depth>2){
        if(inPre){html+='</pre>';inPre=false}
        html+=`<div class="hsi-perm-ls-subheader">${escHtml(rawLine.trim())}</div>`
      }
      continue
    }
    if(/^-{20,}$/.test(rawLine.trim())){
      if(inPre){html+='</pre>';inPre=false}
      html+='<hr class="hsi-sep">'
      continue
    }
    if(!inPre&&rawLine.trim()){html+='<pre class="hsi-pre">';inPre=true}
    if(inPre)html+=escHtml(rawLine)+'\n'
  }
  if(inPre)html+='</pre>'
  return html
}

function renderPermFile(lines){
  const TOP_BTN=`<a href="#hsi-top" style="font-size:0.76em;text-decoration:none;color:#6c757d;padding:2px 8px;border:1px solid #dee2e6;border-radius:12px;white-space:nowrap;flex-shrink:0;" title="Top">▲ TOP</a>`
  const tocEntries=[],sectionId_={v:0}
  let mainHeader=null,capturedRawLines=[],state='scanning'

  for(const line of lines){
    if(state==='scanning'){
      const secM=line.match(/^(.+)\s+-\s+ex\.:.*$/)
      if(secM)mainHeader=line
      if(/^<div class=["']log-block["']>$/.test(line.trim()))state='in-logblock'
    } else if(state==='in-logblock'){
      if(line.trim()==='</div>')state='done'
      else capturedRawLines.push(line)
    }
  }

  const sections=parsePermSections(capturedRawLines.join('\n'))
  let body=''

  if(mainHeader){
    const secM=mainHeader.match(/^(.+)\s+-\s+ex\.:.*$/)
    if(secM){
      const anchor=`hsi-s-${sectionId_.v++}`
      tocEntries.push(`<li><a href="#${anchor}">${escHtml(secM[1])}</a></li>`)
      body+=`<div class="hsi-h4" id="${anchor}">${TOP_BTN} ${escHtml(mainHeader)}</div>`
    }
  }

  body+=`<div class="hsi-perm-split" style="margin-bottom:8px;">
    <div class="hsi-perm-col"><div class="hsi-perm-col-header">Captured Filesystemdetails</div></div>
    <div class="hsi-perm-col"><div class="hsi-perm-col-header">Comparison of working Filesystemdetails
      <button class="hsi-upload-btn" onclick="hsiPermUpload(this)">&#128196; Load reference file</button>
      <span class="hsi-ref-version-badge"></span>
    </div></div>
  </div>`

  for(const sec of sections){
    const anchor=`hsi-perm-${sectionId_.v++}`
    tocEntries.push(`<li><a href="#${anchor}">${escHtml(sec.path)}</a></li>`)
    body+=`<div class="hsi-h4" id="${anchor}">${TOP_BTN} ls -lah ${escHtml(sec.path)}</div>`
    body+=`<div class="hsi-perm-split">`
    body+=`<div class="hsi-perm-col"><div class="hsi-log-block">${renderPermContentLines(sec.lines)}</div></div>`
    body+=`<div class="hsi-perm-col"><div class="hsi-log-block hsi-ref-section" data-ref-path="${escHtml(sec.path)}"><div class="hsi-perm-ref-empty">No reference file loaded.</div></div></div>`
    body+=`</div>`
  }

  let out=`<a id="hsi-top" style="display:block;"></a>`
  if(tocEntries.length)out+=`<div class="hsi-toc"><strong>Contents</strong><button onclick="_hsiCopyContent(this)" style="float:right;font-size:0.72em;color:#6c757d;background:none;border:1px solid #dee2e6;border-radius:4px;padding:1px 8px;cursor:pointer;line-height:1.6;">📋 Copy</button><ul>${tocEntries.join('')}</ul></div>`
  return out+body
}

function hsiTransformLine(line){
  // Replace placeholders before HTML escaping
  let s = line
  s = s.replace(/<font color="red">WARNING:<\/font>/g, '§WARN§')
  s = s.replace(/<font color=red>WARNING:<\/font>/g, '§WARN§')
  s = s.replace(/PASSED:/g, '§PASS§')
  s = s.replace(/WARNING:/g, '§WARN§')
  // FAILED:
  s = s.replace(/FAILED:/g, '§FAIL§')
  const _hasWarn = s.includes('§WARN§')
  const _hasPass = s.includes('§PASS§')

  // Detect block-level markers before escaping
  const isLogBlock = s.includes('<div class="log-block"') || s.includes("<div class='log-block'")
  const isLogBlockClose = s.trim() === '</div>' && !s.includes('<div')
  const isPermSplit = s.includes('<div class="perm-split"') || s.includes("<div class='perm-split'")
  const isPermCol = s.includes('<div class="perm-col"') || s.includes("<div class='perm-col'")
  const isPermColHdr = s.includes('<div class="perm-col-header"') || s.includes("<div class='perm-col-header'")
  const isPermRefEmpty = s.includes('<div class="perm-ref-empty"') || s.includes("<div class='perm-ref-empty'")
  const isDivClose = s.trim() === '</div>'
  const hasInput = s.includes('<input type="file"')
  const hasButton = s.includes('<button class="perm-upload-btn"')
  const isSep = /^-{20,}$/.test(s.trim())

  if(hasInput) return { isBlock: true, html: '' }

  if(isLogBlock || isPermSplit || isPermCol || isPermColHdr || isPermRefEmpty || isDivClose || hasButton || isSep){
    let html = s

    // log-block: remap class
    html = html.replace(/<div class=['"]log-block['"]\s*(id=['"][^'"]*['"])?\s*>/gi, (m, idAttr) => {
      return `<div class="hsi-log-block"${idAttr ? ' '+idAttr : ''}>`
    })
    html = html.replace(/<div class=['"]perm-split['"]>/gi, '<div class="hsi-perm-split">')
    html = html.replace(/<div class=['"]perm-col['"]>/gi, '<div class="hsi-perm-col">')
    html = html.replace(/<div class=['"]perm-col-header['"]>/gi, '<div class="hsi-perm-col-header">')
    html = html.replace(/<div class=['"]perm-ref-empty['"]>/gi, '<div class="hsi-perm-ref-empty">')
    html = html.replace(/<button class="perm-upload-btn"([^>]*?)>/gi, (m,attrs)=>{
      const a=attrs.replace(/\s*onclick\s*=\s*(?:"[^"]*"|'[^']*')/gi,'')
      return `<button class="hsi-upload-btn"${a} onclick="hsiPermUpload(this)">`
    })
    // sep
    if(isSep) html = '<hr class="hsi-sep">'
    // badges
    html = html.replace(/§PASS§/g, '<span class="hsi-badge-pass">✓ PASSED:</span>')
    html = html.replace(/§WARN§/g, '<span class="hsi-badge-warn">WARNING:</span>')
    html = html.replace(/§FAIL§/g, '<span class="hsi-badge-fail">✗ FAILED:</span>')
    return { isBlock: true, html, isWarn: _hasWarn, isPass: _hasPass }
  }

  // Regular line: HTML-escape then inline transforms
  let esc = s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')

  // Restore inline allowed tags via regex (mirrors the perl in the bash script)
  // links
  esc = esc.replace(/&lt;a\s+href=(?:"?|'?)([^"' >]+)(?:"?|'?)(?:\s+target=(?:"?|'?)[^"' >]*(?:"?|'?))?\s*&gt;(.*?)&lt;\/a&gt;/gi,
    '<a href="$1" target="_blank" rel="noopener noreferrer">$2</a>')
  // font color
  esc = esc.replace(/&lt;font\s+color=(?:"?|'?)([^"' >]+)(?:"?|'?)&gt;(.*?)&lt;\/font&gt;/gi,
    '<span style="color:$1">$2</span>')
  // inline tags
  esc = esc.replace(/&lt;(\/?)(b|u|i|strong|em|code|br|small|mark)&gt;/gi, '<$1$2>')
  // badges
  esc = esc.replace(/§PASS§/g, '<span class="hsi-badge-pass">✓ PASSED:</span>')
  esc = esc.replace(/§WARN§/g, '<span class="hsi-badge-warn">WARNING:</span>')
  esc = esc.replace(/§FAIL§/g, '<span class="hsi-badge-fail">✗ FAILED:</span>')

  return { isBlock: false, html: esc, isWarn: _hasWarn, isPass: _hasPass }
}

// (activateNav already handles HSI panel hide inline)

;(function(){
  const handle=document.getElementById('nav-resize-handle')
  const nav=document.getElementById('navTree')
  if(!handle||!nav) return
  let dragging=false, startX=0, startW=0
  handle.addEventListener('mousedown',e=>{
    dragging=true; startX=e.clientX; startW=nav.offsetWidth
    handle.classList.add('dragging')
    document.body.style.cursor='col-resize'
    document.body.style.userSelect='none'
    e.preventDefault()
  })
  document.addEventListener('mousemove',e=>{
    if(!dragging) return
    const w=Math.min(500,Math.max(120,startW+(e.clientX-startX)))
    nav.style.width=w+'px'
  })
  document.addEventListener('mouseup',()=>{
    if(!dragging) return
    dragging=false
    handle.classList.remove('dragging')
    document.body.style.cursor=''
    document.body.style.userSelect=''
  })
})()

// ── Global Search (topbar) ─────────────────────────────────────────────────
// Searches all structured pages of the ACTIVE session (HSI tabs, Topology,
// Version History, Configuration). Builds an in-memory text index on demand,
// shows grouped results, double-click jumps to the page + highlights the hit.
let _gsTimer=null, _gsResults=[]

function _gsActiveSession(){
  let s=sess(activeFsidId)||fsidSessions[fsidSessions.length-1]||null
  if(s&&s.hsiParentId) s=sess(s.hsiParentId)||s
  return s
}

async function _gsReadHandle(h){ try{ const f=await h.getFile(); return await f.text() }catch(e){ return '' } }

async function buildSearchIndex(s){
  if(!s) return []
  if(s._searchIndex && s._searchIndexFor===s.id) return s._searchIndex
  const idx=[]
  const add=(text,pageTitle,navKind,navKey,subKey,sid)=>{
    if(text && text.trim()) idx.push({sid:sid||s.id,navKind,navKey,subKey:subKey??null,pageTitle,text})
  }
  if(s.type==='hsi'){
    let tabs=[]; try{ tabs=hsiGetTabList(s) }catch(e){ tabs=[] }
    for(const tab of tabs){
      const title=(tab.label||'').replace(/_/g,' ')
      const _tlow=title.toLowerCase()
      if(_tlow.includes('runtime')&&_tlow.includes('dump')) continue  // runtime dumps have their own viewer
      try{
        if(tab.type==='file'){
          const r=hsiResolveFile(s,tab.file); if(r) add(await _gsReadHandle(r.handle),title,'hsi',tab.id,null)
        } else if(tab.type==='md-file'){
          const h=s.hsiMdFiles?.[tab.file]; if(h) add(await _gsReadHandle(h),title,'hsi',tab.id,null)
        } else if(tab.type==='group'){
          for(const sf of (tab.subfiles||[])){
            const r=hsiResolveFile(s,sf); if(!r) continue
            const sub=sf.replace(/^[\d]+_/,'').replace(/\.(log|md)$/i,'')
            add(await _gsReadHandle(r.handle),title+' › '+sub,'hsi',tab.id,sf)
          }
        } else if(tab.type==='hsi-config'){
          for(const db of (s.hsiConfigData?.databases||[])){
            for(const ini of (db.iniHandles||[])){
              const t=ini.content!==undefined?ini.content:await _gsReadHandle(ini.handle)
              add(t,title+' › '+db.name+' › '+ini.name,'hsi',tab.id,db.name)
            }
          }
        } else if(tab.type==='dyn-group'){
          for(const dt of (tab.tabs||[])){ if(dt.handle) add(await _gsReadHandle(dt.handle),title+' › '+(dt.label||''),'hsi',tab.id,dt.id) }
        } else if(tab.type==='dyn-explorer' && tab.handle){
          try{ for await(const [name,h] of tab.handle.entries()){ if(h.kind==='file'&&/\.(md|log|txt)$/i.test(name)&&name.toLowerCase()!=='rtetemp.txt') add(await _gsReadHandle(h),title+' › '+name,'hsi',tab.id,null) } }catch(e){}
        }
      }catch(e){}
    }
    // Pages surfaced from child FSIDs (Topology / Version History / HOSTS)
    for(const cs of fsidSessions.filter(c=>c.hsiParentId===s.id)){
      try{
        if(cs.loadedFiles?.['topology.txt']) add(await _gsReadHandle(cs.loadedFiles['topology.txt']),'Topology','panel','topology',null,cs.id)
        if(cs.versionHistoryHandle) add(await _gsReadHandle(cs.versionHistoryHandle),'Version History','panel','versionhistory',null,cs.id)
        if(cs.hostsFileHandle) add(await _gsReadHandle(cs.hostsFileHandle),'HOSTS','panel','hosts',null,cs.id)
      }catch(e){}
    }
  } else {
    try{
      if(s.loadedFiles?.['topology.txt']) add(await _gsReadHandle(s.loadedFiles['topology.txt']),'Topology','panel','topology',null)
      if(s.versionHistoryHandle) add(await _gsReadHandle(s.versionHistoryHandle),'Version History','panel','versionhistory',null)
      if(s.hostsFileHandle) add(await _gsReadHandle(s.hostsFileHandle),'HOSTS','panel','hosts',null)
      for(const cf of (s.configFileHandles||[])){
        const t=cf.content!==undefined?cf.content:await _gsReadHandle(cf.handle)
        add(t,'Configuration › '+(cf.name||''),'panel','configuration',cf.name)
      }
    }catch(e){}
  }
  s._searchIndex=idx; s._searchIndexFor=s.id
  return idx
}

function _gsSnippet(text,pos,qlen){
  const start=Math.max(0,pos-40), end=Math.min(text.length,pos+qlen+70)
  const clean=x=>x.replace(/\s+/g,' ')
  const pre=clean(text.slice(start,pos)), mid=clean(text.slice(pos,pos+qlen)), post=clean(text.slice(pos+qlen,end))
  return (start>0?'…':'')+escHtml(pre)+'<mark>'+escHtml(mid)+'</mark>'+escHtml(post)+(end<text.length?'…':'')
}

function globalSearchOnInput(v){
  clearTimeout(_gsTimer)
  const q=(v||'').trim()
  const resEl=document.getElementById('global-search-results')
  if(q.length<2){ if(resEl) resEl.style.display='none'; return }
  _gsTimer=setTimeout(()=>runGlobalSearch(q),200)
}

function globalSearchKey(e){ if(e.key==='Escape'){ const r=document.getElementById('global-search-results'); if(r) r.style.display='none' } }

async function runGlobalSearch(q){
  const resEl=document.getElementById('global-search-results'); if(!resEl) return
  const s=_gsActiveSession()
  if(!s){ resEl.innerHTML='<div class="gs-empty">No session loaded.</div>'; resEl.style.display='block'; return }
  resEl.style.display='block'
  resEl.innerHTML='<div class="gs-empty">Indexing…</div>'
  const idx=await buildSearchIndex(s)
  const cur=(document.getElementById('global-search')?.value||'').trim()
  if(cur!==q) return   // query changed while indexing
  const ql=q.toLowerCase()
  const groups=[]; let total=0
  for(const e of idx){
    const tl=e.text.toLowerCase()
    let from=0,pos,hits=[]
    while((pos=tl.indexOf(ql,from))!==-1 && hits.length<5){ hits.push(pos); from=pos+ql.length }
    if(hits.length){ groups.push({e,hits,more:tl.indexOf(ql,from)!==-1}); total+=hits.length }
  }
  renderSearchResults(groups,q,total,s.label||'(session)')
}

function renderSearchResults(groups,q,total,sessionLabel){
  const resEl=document.getElementById('global-search-results'); if(!resEl) return
  _gsResults=[]
  const sessBar=`<div class="gs-session" title="Scope of this search — open a page of another HSI/FSID to switch the active session">🔎 ${escHtml(sessionLabel||'')}</div>`
  if(!groups.length){ resEl.innerHTML=sessBar+'<div class="gs-empty">No matches.</div>'; resEl.style.display='block'; return }
  let html=sessBar
  for(const g of groups){
    html+=`<div class="gs-group-hdr">${escHtml(g.e.pageTitle)} · ${g.hits.length}${g.more?'+':''}</div>`
    for(const pos of g.hits){
      const ri=_gsResults.length
      _gsResults.push({sid:g.e.sid,navKind:g.e.navKind,navKey:g.e.navKey,subKey:g.e.subKey,query:q})
      html+=`<div class="gs-hit" data-ri="${ri}" title="Double-click to open"><div class="gs-snippet">${_gsSnippet(g.e.text,pos,q.length)}</div></div>`
    }
  }
  html+=`<div class="gs-hint">${total} match(es) · double-click a result to jump</div>`
  resEl.innerHTML=html
  resEl.style.display='block'
}

async function globalSearchJumpTo(r){
  if(!r) return
  const resEl=document.getElementById('global-search-results'); if(resEl) resEl.style.display='none'
  try{
    if(r.navKind==='hsi') await activateHsiTab(r.sid, r.navKey, r.subKey)
    else activateNavItem(r.sid, r.navKey)
  }catch(e){}
  const delay=r.navKind==='hsi'?140:280
  setTimeout(()=>{
    const panel = r.navKind==='hsi' ? document.getElementById('panel-hsi') : document.getElementById('panel-'+r.navKey)
    _gsHighlightInPanel(panel, r.query)
  }, delay)
}

function _gsHighlightInPanel(panel,query){
  if(!panel||!query) return
  const ql=query.toLowerCase()
  const walker=document.createTreeWalker(panel,NodeFilter.SHOW_TEXT,null)
  let node
  while((node=walker.nextNode())){
    const i=node.nodeValue.toLowerCase().indexOf(ql)
    if(i===-1) continue
    try{
      const range=document.createRange()
      range.setStart(node,i); range.setEnd(node,i+query.length)
      const mark=document.createElement('mark'); mark.className='gs-flash'
      range.surroundContents(mark)
      mark.scrollIntoView({block:'center',behavior:'smooth'})
      setTimeout(()=>{ if(mark.parentNode){ const t=document.createTextNode(mark.textContent); mark.parentNode.replaceChild(t,mark) } },1800)
    }catch(e){
      const el=node.parentElement
      if(el){ el.classList.add('gs-flash'); el.scrollIntoView({block:'center',behavior:'smooth'}); setTimeout(()=>el.classList.remove('gs-flash'),1800) }
    }
    return
  }
}

function _gsSetPlaceholder(){
  const inp=document.getElementById('global-search'); if(!inp) return
  const s=_gsActiveSession()
  inp.placeholder = s ? `🔍 Search: ${s.label||'active session'}` : '🔍 Search all pages of the active session…'
}

function gsUpdateEnabled(){
  const inp=document.getElementById('global-search'); if(!inp) return
  const has=fsidSessions.length>0
  inp.disabled=!has
  if(!has){ inp.value=''; const r=document.getElementById('global-search-results'); if(r) r.style.display='none' }
  _gsSetPlaceholder()
}

document.addEventListener('DOMContentLoaded',()=>{
  const resEl=document.getElementById('global-search-results')
  if(resEl && !resEl._wired){
    resEl._wired=true
    resEl.addEventListener('dblclick',e=>{ const row=e.target.closest('.gs-hit'); if(!row) return; const r=_gsResults[+row.dataset.ri]; if(r) globalSearchJumpTo(r) })
  }
  document.addEventListener('mousedown',e=>{
    const wrap=document.getElementById('global-search-wrap')
    if(wrap && !wrap.contains(e.target)){ const r=document.getElementById('global-search-results'); if(r) r.style.display='none' }
  },true)
  gsUpdateEnabled()
})
