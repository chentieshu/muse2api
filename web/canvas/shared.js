// Canvas icons and starter prints are built into workspace.html. No requests to a CDN.
const CanvasUI = (() => {
  const paths = {
    image:'<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="9" cy="9" r="2"/><path d="m4 18 5-5 3 3 5-6 4 5"/>',
    video:'<rect x="2" y="5" width="14" height="14" rx="3"/><path d="m16 10 5-3v10l-5-3"/>',
    upload:'<path d="M12 16V3M7 8l5-5 5 5M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/>',
    addImage:'<path d="M12 3H6a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3h12a3 3 0 0 0 3-3v-6M16 6h6m-3-3v6"/><circle cx="8.5" cy="8.5" r="1.8"/><path d="m4 18 5-5 3 3 4-5 5 6"/>',
    arrow:'<path d="M12 20V4m-7 7 7-7 7 7"/>',
    plus:'<path d="M5 12h14M12 5v14"/>',minus:'<path d="M5 12h14"/>',
    fit:'<path d="M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5"/><rect x="8" y="8" width="8" height="8" rx="1.5"/>',
    grid:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    close:'<path d="m6 6 12 12M6 18 18 6"/>',
    frame:'<rect x="2.5" y="5" width="19" height="14" rx="2.5"/>',
    time:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    download:'<path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"/>',
    pause:'<path d="M8 5v14m8-14v14"/>',
    play:'<path d="m7 4 12 8-12 8z" fill="currentColor"/>',
    expand:'<path d="M14 4h6v6M20 4l-7 7M4 14v6h6m-6 0 7-7"/>',
    copy:'<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 5V3H3v13h2"/>',
    pointer:'<path d="M4 3l16 10-7 1-4 7z"/>',
    hand:'<path d="M7 12V6a1.6 1.6 0 0 1 3.2 0v5-7a1.6 1.6 0 0 1 3.2 0v7-5.5a1.6 1.6 0 0 1 3.2 0V12 8a1.6 1.6 0 0 1 3.2 0v7a6.8 6.8 0 0 1-6.8 7h-.7c-3 0-4.3-1.5-5.7-3.5l-4-6a1.7 1.7 0 0 1 2.6-2.1L7 12.8z"/>',
    note:'<path d="M14 21H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v8zM14 21v-5q0-2 2-2h5M8 8h8m-8 4h3"/>',
    undo:'<path d="m8 5-5 5 5 5M3 10h11a6 6 0 0 1 0 12" transform="translate(0 -2)"/>',
    redo:'<path d="m16 5 5 5-5 5m5-5H10a6 6 0 0 0 0 12" transform="translate(0 -2)"/>',
    layers:'<path d="m12 3 10 5-10 5L2 8zm-10 9 10 5 10-5M2 16l10 5 10-5"/>',
    chevron:'<path d="m6 9 6 6 6-6"/>',
    pencil:'<path d="m4 15-1 6 6-1L21 8l-5-5zm9-9 5 5"/>',
    remove:'<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>',
    spark:'<path d="M10 4c1 7 2.5 8 8 9-5.5 1-7 2-8 9-1-7-2.5-8-8-9 5.5-1 7-2 8-9zM19 2v6m-3-3h6"/>',
    check:'<path d="m4 13 5 5L20 6"/>',
    saved:'<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
    reset:'<path d="M3 4v6h6m-6 0a9 9 0 1 1 2 8"/>',
    help:'<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.6 2.6 0 1 1 3.3 2.5Q12 12 12 14M12 17h.01"/>',
    panel:'<rect x="2.5" y="4" width="19" height="16" rx="3"/><path d="M14 4v16"/>',
    target:'<circle cx="12" cy="12" r="7"/><path d="M12 2v5m0 10v5M2 12h5m10 0h5"/><circle cx="12" cy="12" r="1"/>',
    enter:'<path d="M20 5v10H4m5-5-5 5 5 5"/>',
    info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v.5"/>',
    camera:'<path d="M9 4h6l2 3h5v13H2V7h5z"/><circle cx="12" cy="13.5" r="4"/>',
    edit:'<path d="M5 5h14M5 10h10m-10 5h5m8-3 3 3-6 6h-3v-3z"/>',
    sliders:'<path d="M3 7h4m4 0h10M3 17h10m4 0h4"/><circle cx="9" cy="7" r="2"/><circle cx="15" cy="17" r="2"/>',
    library:'<rect x="3" y="6" width="14" height="15" rx="2"/><path d="M8 3h11a2 2 0 0 1 2 2v11M4 18l5-5 3 3 2-2 3 3"/><circle cx="8" cy="10" r="1"/>',
    more:'<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
    board:'<path d="M7 2v20m10-20v20M2 7h20M2 17h20"/>',
    next:'<path d="m9 6 6 6-6 6"/>',
  };
  const icon = name => '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + paths[name] + '</svg>';
  // Only static UI strings pass through button(). All user data uses textContent.
  const button = (cmd,glyph,title,show=false) =>
    '<button type="button" data-cmd="'+cmd+'" title="'+title+'" aria-label="'+title+'">'+
      (glyph?icon(glyph):'')+(show?'<span>'+title+'</span>':'')+'</button>';
  const dimensions = ['1:1','4:3','3:4','16:9','9:16','21:9'];
  const uid = () => crypto.randomUUID?.() || crypto.getRandomValues(new Uint32Array(4)).join('-');
  const clamp = (value,lo,hi) => Math.min(hi,Math.max(lo,value));
  const clock = ms => {
    const s = Math.max(0, Math.floor(ms/1000));
    return String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0');
  };
  const samples = [
    {title:'落日山谷', size:'4:3', src:'{{print0}}',
     prompt:'橙红冲锋衣的旅人站在悬崖边，远处落日照亮层叠群山和蜿蜒河谷。琥珀色逆光，深蓝松林剪影，复古丝网版画，细腻纸张颗粒。',
     motion:'从旅人身后缓慢推进，山风吹动红围巾，飞鸟掠过落日，河面泛起金光。保留远山层次和版画质感。'},
    {title:'林间泛舟', size:'16:9', src:'{{print1}}',
     prompt:'雪山与冷杉林之间，一艘橘色独木舟驶过青绿色的湖面。清晨薄雾，电影宽银幕构图，复古版画，细腻颗粒。',
     motion:'低机位贴近水面，平稳向右跟随橘色小舟。桨叶划过水面，薄雾从针叶林间散开，远处雪山保持稳定。'},
    {title:'星夜营地', size:'16:9', src:'{{print2}}',
     prompt:'星光下的山间营地，金黄色帐篷在深蓝松林中发光，银河与流星划过远山。冷暖对比，手绘旅行海报，细腻颗粒。',
     motion:'固定广角镜头，帐篷内的暖光轻轻摇曳，松枝随风摆动，一颗流星从左上方划过银河。夜色宁静，保持版画质感。'}
  ];
  return {icon,button,dimensions,uid,clamp,clock,samples};
})();
