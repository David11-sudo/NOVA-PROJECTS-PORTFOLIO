let currentFolder=null;
const $=id=>document.getElementById(id);
function esc(v){return String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
async function extractSite(){
 const url=$("url").value.trim();if(!url){$("status").textContent="Enter a website address.";return;}
 $("run").disabled=true;$("status").textContent="NOVA is collecting public pages and linked assets. Please wait...";$("results").classList.add("hidden");
 try{
  const response=await fetch("/api/extract",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({url,pages:$("pages").value})});
  const data=await response.json();if(!response.ok)throw new Error(data.error||"Extraction failed");
  currentFolder=data.output_folder;render(data);$("status").textContent="Website extraction finished. Click DOWNLOAD EVERYTHING to save the ZIP.";
 }catch(e){$("status").textContent="Error: "+e.message;}finally{$("run").disabled=false;}
}
function render(d){
 $("results").classList.remove("hidden");$("site").textContent=d.target;
 $("pagesCount").textContent=d.pages_scanned;$("assetsCount").textContent=d.assets_downloaded;
 $("sizeCount").textContent=(d.bytes_downloaded/1048576).toFixed(2)+" MB";$("folder").textContent=d.output_folder;
 $("tech").innerHTML=d.technologies_detected.map(x=>`<span class="chip">${esc(x)}</span>`).join("")||"No clear technology signatures found.";
 $("security").innerHTML=Object.entries(d.security_headers).map(([k,v])=>`<div class="item"><b>${esc(k)}</b><br><span class="muted">${esc(v)}</span></div>`).join("");
 $("pageList").innerHTML=d.pages.map(p=>`<div class="item"><b>${esc(p.title||"(untitled)")}</b><br><a target="_blank" rel="noopener" href="${esc(p.url)}">${esc(p.url)}</a><br><span class="muted">HTTP ${esc(p.status)} · Saved: ${esc(p.saved_as||"No file")}</span></div>`).join("");
 $("seo").innerHTML=d.pages.map(p=>`<div class="item"><b>${esc(p.title||"No title")}</b><br><span class="muted">${esc(p.description||"No meta description")} · ${(p.headings||[]).length} headings</span></div>`).join("");
 $("assetList").innerHTML=d.assets.slice(0,100).map(a=>`<div class="item"><span class="muted">${esc(a.type||"asset")}</span><br>${esc(a.url)}<br><small>${esc(a.saved_as||a.status||"")}</small></div>`).join("")||"No linked assets downloaded.";
 $("limits").innerHTML=d.limitations.map(x=>`<li>${esc(x)}</li>`).join("");
}
async function downloadZip(){
 if(!currentFolder){$("status").textContent="Extract a website first.";return;}
 $("status").textContent="Preparing your ZIP download...";
 try{const r=await fetch("/api/download",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({folder:currentFolder})});if(!r.ok){let e=await r.json();throw Error(e.error||"Download failed");}
 const blob=await r.blob(),a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download="NOVA_Website_Extraction.zip";a.click();URL.revokeObjectURL(a.href);$("status").textContent="ZIP download started. Check your Downloads folder.";
 }catch(e){$("status").textContent="Download error: "+e.message;}
}

const sourceInput=document.getElementById("sourceZip");
if(sourceInput){sourceInput.addEventListener("change",()=>{$("sourceUpload").disabled=!sourceInput.files.length;});}
async function uploadSource(){
 if(!currentFolder){$("sourceStatus").textContent="Extract a website first.";return;}
 const file=$("sourceZip").files[0];if(!file){$("sourceStatus").textContent="Choose a ZIP archive first.";return;}
 const form=new FormData();form.append("folder",currentFolder);form.append("source_zip",file);
 $("sourceUpload").disabled=true;$("sourceStatus").textContent="Analyzing authorized source files...";
 try{const r=await fetch("/api/source-upload",{method:"POST",body:form});const d=await r.json();if(!r.ok)throw Error(d.error||"Source analysis failed");
  const groups=Object.entries(d.categories).map(([k,v])=>`${k.replaceAll("_"," ")}: ${v.length} file(s)`).join(" · ");
  $("sourceStatus").textContent=`Added ${d.files_saved} source files. ${groups}.`;
  $("sourceSummary").textContent=`${d.files_saved} files (${(d.bytes_saved/1048576).toFixed(2)} MB) saved in authorized_source/. Backend, schema, configuration and frontend files are classified in NOVA_SOURCE_ANALYSIS.json. Secret files and likely database dumps were excluded.`;
 }catch(e){$("sourceStatus").textContent="Error: "+e.message;}finally{$("sourceUpload").disabled=false;}
}
