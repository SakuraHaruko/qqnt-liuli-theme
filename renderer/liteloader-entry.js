// 琉璃主题插件 · LiteLoaderQQNT 渲染进程入口
// 主题主体由 main/index.js 通过主进程管线注入（与上游 SnowLora 版保持一致）；
// 本入口仅负责在 LiteLoaderQQNT 插件设置页打开「琉璃」时挂载同一套设置面板。

export async function onSettingWindowCreated(view) {
  const deadline = Date.now() + 8000;
  while (typeof window.__liuliRenderSettings !== 'function' && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 60));
  }
  if (typeof window.__liuliRenderSettings === 'function') {
    if (window.SnowLoraLiuli?.ready) {
      try { await window.SnowLoraLiuli.ready; } catch {}
    }
    await window.__liuliRenderSettings(view);
    return;
  }
  const tip = document.createElement('div');
  tip.style.cssText = 'padding:16px;font-size:13px;opacity:0.85;line-height:1.6;';
  tip.textContent = '琉璃主题正在初始化，或在 QQ 左侧设置栏的「琉璃」入口中打开设置。';
  view.appendChild(tip);
}
