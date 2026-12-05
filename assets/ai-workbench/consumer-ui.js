// Pure consumer presentation helpers. No network, admission or storage authority.
export function orderedResults(jobs) {
  return [...jobs].filter(j=>j.status==='success').sort((a,b)=>{
    const aTime=Date.parse(a.finishedAt||a.createdAt),bTime=Date.parse(b.finishedAt||b.createdAt);
    return (Number.isFinite(aTime)?aTime:Infinity)-(Number.isFinite(bTime)?bTime:Infinity)||a.id.localeCompare(b.id);
  });
}
export function visibleResult(sequence,id,original) {
  return original?null:sequence.find(j=>j.id===id)||null;
}
export function consumerColorText(color) {
  return {name:color.displayName||color.name||color.id,english:color.titleEn||'英文名稱尚未提供',code:color.id,series:color.displaySeries||color.series||'AKS COLORS',image:color.displayImageUrl||null};
}
