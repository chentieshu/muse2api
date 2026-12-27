function canvasTemplate() {
  const {button:b,icon} = CanvasUI;
  return `
    <section class="mc-space" aria-label="画布工作区">
      <div class="mc-view" tabindex="0" role="region" aria-label="创作画布，拖动空白平移，滚轮缩放">
        <div class="mc-plane">
          <svg class="mc-links" width="1" height="1" aria-hidden="true"></svg>
        </div>
        <div class="mc-marquee" hidden></div>
      </div>
      <header class="mc-top">
        <div class="mc-title">
          <button type="button" data-cmd="rename" title="重命名画布"><strong></strong>${icon('pencil')}</button>
          <input class="mc-name" hidden maxlength="46" aria-label="画布名称">
          <span class="mc-saved" role="status"></span>
        </div>
        <div class="mc-history">
          ${b('undo','undo','撤销排版 (Ctrl / ⌘ Z)')}
          ${b('redo','redo','重做排版 (Ctrl / ⌘ Shift Z)')}
          <i></i>
          ${b('layers','layers','图层',true)}
          ${b('options','more','画布选项')}
          ${b('open-panel','panel','展开创作面板')}
        </div>
      </header>
      <div class="mc-palette mc-bar" role="toolbar" aria-label="画布工具">
        ${b('pointer','pointer','选择与移动 (V)')}
        ${b('hand','hand','平移画布 (H)')}
        <i></i>
        ${b('upload','addImage','导入图片 (I)')}
        ${b('note','note','添加便签 (N)')}
        <i></i>
        ${b('arrange','grid','自动排列')}
      </div>
      <div class="mc-boot" role="status"><i class="mc-breathe"></i>正在恢复画布…</div>
      <div class="mc-empty" hidden>
        <div>${icon('addImage')}</div>
        <strong>把素材拖到这里</strong>
        <p>也可以粘贴图片，或从创作面板开始。</p>
        <div>${b('upload', 'upload','导入图片',true)}${b('examples','library','试用示例',true)}</div>
      </div>
      <div class="mc-welcome" hidden>
        <span>${icon('library')}灵感示例</span><span>选择图片，试用提示词</span>
        ${b('dismiss-examples','close','移除示例')}
      </div>
      <div class="mc-callout" hidden role="status"></div>
      <div class="mc-zoom mc-bar">
        ${b('minus','minus','缩小 (-)')}
        <button type="button" data-cmd="reset" title="实际大小 (1)">100%</button>
        ${b('plus','plus','放大 (+)')}
        <i></i>${b('fit','fit','适应画布 (0)')}
      </div>
      <div class="mc-foot">
        <button type="button" data-cmd="active" class="mc-count" hidden></button>
        ${b('help','help','操作指南与快捷键 (?)')}
      </div>
      <div class="mc-floating mc-bar" role="toolbar" aria-label="所选素材的操作" hidden></div>
      <section class="mc-layers mc-popover" hidden>
        <header><b>图层</b>${b('close-menu','close','关闭图层')}</header>
        <div class="mc-layer-list"></div>
        <footer>${b('to-front',null,'置于顶层',true)}${b('to-back',null,'置于底层',true)}</footer>
      </section>
      <div class="mc-options mc-popover" hidden>
        ${b('rename','pencil','重命名画布',true)}
        ${b('examples','library','打开灵感示例',true)}
        ${b('clear-board','remove','清空画布',true)}
        ${b('help','help','操作指南',true)}
      </div>
      <div class="mc-drop" hidden>${icon('addImage')}松开以导入图片</div>
    </section>
    <div class="mc-mobile">
      <button type="button" data-cmd="open-panel">${icon('spark')}<span>打开创作面板</span></button>
      ${b('mobile-image','image','图片',true)}${b('mobile-video','video','视频',true)}
    </div>
    <button type="button" class="mc-shade" aria-label="收起创作面板" data-cmd="collapse" hidden></button>
    <form class="mc-dock" autocomplete="off" aria-label="创作面板">
      <header class="mc-panel-head">
        <h2>${icon('spark')}创作面板</h2>
        ${b('collapse','panel','收起创作面板')}
      </header>
      <div class="mc-fields">
        <div class="mc-modes">
          ${b('image','image','图片',true)}${b('video','video','视频',true)}
        </div>
        <div class="mc-model"><span class="mc-model-mark">${icon('layers')}</span><strong></strong><small></small></div>
        <div class="mc-permission" hidden>当前账号没有生成权限，可继续整理画布或联系总管理员。</div>
        <section class="mc-field">
          <header><label for="mc-prompt">提示词</label>
            ${b('ideas','spark','灵感',true)}
          </header>
          <div class="mc-prompt">
            <textarea id="mc-prompt" rows="4" maxlength="4000" aria-label="提示词"></textarea>
            <footer>
              ${b('shots','time','分段描述',true)}
              <span class="mc-length"></span>${b('write','expand','展开编辑')}
            </footer>
          </div>
        </section>
        <section class="mc-field">
          <header>
            <b>参考图</b><small class="mc-optional">可选</small>
            <div class="mc-roles" role="group" aria-label="视频参考图用途" hidden>
              <button type="button" data-role="start" title="用这张图作为视频起始画面">首帧</button>
              <button type="button" data-role="subject" title="在提示词中指定主体外观">主体</button>
              <button type="button" data-role="style" title="在提示词中指定视觉风格">风格</button>
            </div>
          </header>
            <div class="mc-source">
            <div class="mc-ref" hidden>
              <img alt="当前参考图" draggable="false">
              <div><b></b><small>将在提交时作为参考图</small></div>
              ${b('clear','close','移除参考图')}
            </div>
            <div class="mc-refs" hidden></div>
            <input type="file" hidden accept="image/png,image/jpeg,image/webp"/>
            <div class="mc-import">${b('add','upload','上传图片',true)}<i></i>${b('pick','target','从画布选择',true)}</div>
          </div>
        </section>
        <section class="mc-field mc-proportions">
          <header><b>画面比例</b><small class="mc-format"></small></header>
          <div class="mc-ratios" role="group" aria-label="画面比例"></div>
        </section>
        <section class="mc-field mc-timing" hidden>
          <header><label for="mc-length">视频时长</label>
            <select class="mc-duration" aria-label="视频时长">
              ${Array.from({length:27},(_,i)=>'<option value="'+(i+4)+'">'+(i+4)+' 秒</option>').join('')}
            </select>
          </header>
          <input type="range" id="mc-length" min="4" max="30" step="1" value="6" aria-label="调整视频时长">
          <div class="mc-ends"><small>4 秒</small><small>30 秒</small></div>
        </section>
        <section class="mc-field mc-styles">
          <header><b>画面风格</b><small>点击加入提示词</small></header>
          <div class="mc-chips"></div>
        </section>
      </div>
      <div class="mc-submit-area">
        <div class="mc-note" role="alert"></div>
        <div class="mc-provider" hidden>
          <span></span>${b('refresh','reset','重新检查')}
          <a class="mc-setup" href="/admin" hidden>接入 Muse</a>
        </div>
        <div class="mc-generate">
          <button type="button" class="mc-draft" data-cmd="draft" title="在画布上保存草稿，不会提交生成">${icon('board')}<span>添加草稿</span></button>
          <button type="submit" class="mc-submit">${icon('spark')}<span>生成图片</span><kbd></kbd></button>
        </div>
      </div>
    </form>
    <dialog class="mc-lightbox">
      <div class="mc-media"></div>
      <header><strong></strong>${b('close','close','关闭预览')}</header>
      <footer></footer>
    </dialog>
    <dialog class="mc-dialog">
      <header><strong></strong>${b('cancel','close','关闭')}</header>
      <div class="mc-dialog-body"></div>
      <footer>${b('cancel',null,'取消',true)}<button type="button" data-cmd="confirm">确认</button></footer>
    </dialog>`;
}
