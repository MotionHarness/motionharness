/** Opt into the actual local Rust collector for CLI/browser contract verification. */
export async function acceptTelemetryBatch(body) {
  const endpoint=process.env.MH_TELEMETRY_TEST_COLLECTOR;
  if(!endpoint)return {accepted:body.events.length};
  const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  if(!response.ok)throw new Error(`Collector rejected ${body.events.map(event=>event.event_name).join(', ')}: ${response.status}`);
  return response.json();
}
