(async (base64, mime, overlay, compositionWidth, format) => {
  const image = new Image();
  image.src = `data:${mime};base64,${base64}`;
  await image.decode();
  const scale = Math.min(1, 1280 / image.width);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const ratio = compositionWidth > 0 ? canvas.width / compositionWidth : 1;
  const sketch = overlay && overlay.sketch;
  const anchor = overlay && overlay.anchor;
  const color = (overlay && overlay.color) || undefined;
  if (sketch && Array.isArray(sketch.items) && sketch.items.length) {
    for (const item of sketch.items) {
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (item.kind === 'pen') {
        const lw = Math.max(1.25, item.strokeWidth * ratio);
        ctx.strokeStyle = item.color;
        ctx.fillStyle = item.color;
        ctx.lineWidth = lw;
        ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
        ctx.shadowBlur = Math.max(2, lw * 0.6);
        ctx.shadowOffsetY = Math.max(0.5, lw * 0.15);
        if (item.points.length === 1) {
          ctx.beginPath();
          ctx.arc(item.points[0][0] * ratio, item.points[0][1] * ratio, lw / 2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.moveTo(item.points[0][0] * ratio, item.points[0][1] * ratio);
          for (let i = 1; i < item.points.length - 1; i++) {
            const xc = ((item.points[i][0] + item.points[i + 1][0]) / 2) * ratio;
            const yc = ((item.points[i][1] + item.points[i + 1][1]) / 2) * ratio;
            ctx.quadraticCurveTo(item.points[i][0] * ratio, item.points[i][1] * ratio, xc, yc);
          }
          const last = item.points[item.points.length - 1];
          ctx.lineTo(last[0] * ratio, last[1] * ratio);
          ctx.stroke();
        }
      } else if (item.kind === 'line') {
        const lw = Math.max(1.25, item.strokeWidth * ratio);
        ctx.strokeStyle = item.color;
        ctx.lineWidth = lw;
        ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
        ctx.shadowBlur = Math.max(2, lw * 0.6);
        ctx.shadowOffsetY = Math.max(0.5, lw * 0.15);
        ctx.beginPath();
        ctx.moveTo(item.from[0] * ratio, item.from[1] * ratio);
        ctx.lineTo(item.to[0] * ratio, item.to[1] * ratio);
        ctx.stroke();
      } else if (item.kind === 'arrow') {
        const lw = Math.max(1.25, item.strokeWidth * ratio);
        const fx = item.from[0] * ratio, fy = item.from[1] * ratio;
        const tx = item.to[0] * ratio, ty = item.to[1] * ratio;
        const dx = tx - fx, dy = ty - fy, len = Math.hypot(dx, dy);
        const headLen = Math.min(Math.max(lw * 3.6, 14), Math.max(10, len * 0.45));
        const angle = Math.atan2(dy, dx), spread = Math.PI / 6.5;
        ctx.strokeStyle = item.color;
        ctx.fillStyle = item.color;
        ctx.lineWidth = lw;
        ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
        ctx.shadowBlur = Math.max(2, lw * 0.6);
        ctx.shadowOffsetY = Math.max(0.5, lw * 0.15);
        if (len > 1) {
          const sx = len > headLen * 0.75 ? tx - Math.cos(angle) * headLen * 0.65 : fx;
          const sy = len > headLen * 0.75 ? ty - Math.sin(angle) * headLen * 0.65 : fy;
          ctx.beginPath();
          ctx.moveTo(fx, fy);
          ctx.lineTo(sx, sy);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(tx, ty);
          ctx.lineTo(tx - headLen * Math.cos(angle - spread), ty - headLen * Math.sin(angle - spread));
          ctx.lineTo(tx - headLen * Math.cos(angle + spread), ty - headLen * Math.sin(angle + spread));
          ctx.closePath();
          ctx.fill();
        }
      } else if (item.kind === 'rect') {
        const lw = Math.max(1.25, item.strokeWidth * ratio);
        ctx.strokeStyle = item.color;
        ctx.lineWidth = lw;
        ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
        ctx.shadowBlur = Math.max(2, lw * 0.6);
        ctx.shadowOffsetY = Math.max(0.5, lw * 0.15);
        const rx = item.x * ratio, ry = item.y * ratio, rw = item.width * ratio, rh = item.height * ratio;
        const radius = Math.min(8 * ratio, rw / 4, rh / 4);
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') ctx.roundRect(rx, ry, rw, rh, radius);
        else ctx.rect(rx, ry, rw, rh);
        ctx.stroke();
      } else if (item.kind === 'ellipse') {
        const lw = Math.max(1.25, item.strokeWidth * ratio);
        ctx.strokeStyle = item.color;
        ctx.lineWidth = lw;
        ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
        ctx.shadowBlur = Math.max(2, lw * 0.6);
        ctx.shadowOffsetY = Math.max(0.5, lw * 0.15);
        ctx.beginPath();
        ctx.ellipse((item.x + item.width / 2) * ratio, (item.y + item.height / 2) * ratio, Math.max(0.5, (item.width / 2) * ratio), Math.max(0.5, (item.height / 2) * ratio), 0, 0, Math.PI * 2);
        ctx.stroke();
      } else if (item.kind === 'text') {
        const fontSize = Math.max(10, item.fontSize * ratio);
        const lineHeight = fontSize * 1.3;
        ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif`;
        ctx.textBaseline = 'top';
        ctx.fillStyle = item.color;
        ctx.shadowColor = 'rgba(0, 0, 0, 0.78)';
        ctx.shadowBlur = Math.max(4, fontSize * 0.28);
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = Math.max(1, fontSize * 0.06);
        const lines = String(item.text).split(/\r?\n/);
        const tx = item.x * ratio, ty = item.y * ratio;
        for (let i = 0; i < lines.length; i++) ctx.fillText(lines[i], tx, ty + i * lineHeight);
      }
      ctx.restore();
    }
  } else if (anchor) {
    const x = anchor.x * ratio, y = anchor.y * ratio;
    if (anchor.width !== undefined) {
      const tone = color || '#169cff', w = anchor.width * ratio, h = anchor.height * ratio, line = Math.min(3, w, h), inset = line / 2;
      ctx.save();
      ctx.strokeStyle = tone; ctx.lineWidth = line; ctx.lineJoin = 'round'; ctx.beginPath();
      const radius = Math.max(0, Math.min(9, w / 2, h / 2) - inset);
      if (typeof ctx.roundRect === 'function') ctx.roundRect(x + inset, y + inset, w - line, h - line, radius);
      else ctx.rect(x + inset, y + inset, w - line, h - line);
      ctx.shadowColor = tone; ctx.shadowBlur = 8; ctx.globalAlpha = 0.45; ctx.stroke();
      ctx.shadowBlur = 2; ctx.globalAlpha = 0.8; ctx.stroke();
      ctx.shadowBlur = 0; ctx.lineWidth = Math.min(1.25, line); ctx.strokeStyle = '#ffffff'; ctx.globalAlpha = 0.78; ctx.stroke();
      ctx.restore();
    } else {
      for (const [tone, line] of [['#ffffff', 5], [color || '#e5484d', 2.5]]) {
        ctx.strokeStyle = tone; ctx.lineWidth = line; ctx.beginPath(); ctx.arc(x, y, 14, 0, Math.PI * 2); ctx.stroke();
      }
    }
  }
  const outMime = format === 'jpg' ? 'image/jpeg' : 'image/png';
  const dataUrl = format === 'jpg' ? canvas.toDataURL(outMime, 0.86) : canvas.toDataURL(outMime);
  return dataUrl.split(',')[1];
})
