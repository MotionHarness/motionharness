import {Download, Languages, Play, Save, SkipForward, Users, Volume2} from 'lucide-react';
import {Button} from '@motionharness/ui/button';

export function ButtonExamples() {
  return <section className="style-library-button-examples" aria-labelledby="button-examples-title">
    <h2 id="button-examples-title">按钮状态</h2>
    <div className="style-library-buttons" role="group" aria-label="常用按钮">
      <Button type="button"><Download/>导出</Button>
      <Button type="button" variant="solid"><Users/>加入内测群</Button>
      <Button type="button" variant="outline">设置</Button>
      <Button type="button" variant="ghost">取消</Button>
      <Button type="button" variant="destructive">删除</Button>
      <Button type="button" variant="outline" disabled>不可用</Button>
    </div>
    <div className="style-library-button-grid">
      <section aria-labelledby="primary-states-title">
        <h3 id="primary-states-title">橙色主按钮</h3>
        <div className="style-library-buttons">
          <Button type="button">默认</Button>
          <Button type="button" style={{background: 'var(--mh-ui-button-primary-hover-fill)'}}>悬停</Button>
          <Button type="button" style={{background: 'var(--mh-ui-button-primary-pressed-fill)', boxShadow: 'none'}}>按下</Button>
          <Button type="button" variant="outline" aria-pressed>选中</Button>
        </div>
      </section>
      <section aria-labelledby="contrast-states-title">
        <h3 id="contrast-states-title">反色实心</h3>
        <div className="style-library-buttons">
          <Button type="button" variant="secondary"><Save/>保存投稿资料</Button>
          <Button type="button" variant="secondary" disabled>不可用</Button>
        </div>
      </section>
      <section aria-labelledby="control-sizes-title">
        <h3 id="control-sizes-title">按钮高度</h3>
        <div className="style-library-buttons">
          <Button type="button" variant="outline" size="xs">24 px</Button>
          <Button type="button" variant="outline" size="sm">28 px</Button>
          <Button type="button" variant="outline">30 px</Button>
          <Button type="button" variant="outline" size="lg">36 px</Button>
        </div>
      </section>
      <section className="style-library-framed-controls" aria-labelledby="framed-controls-title">
        <h3 id="framed-controls-title">方框控件</h3>
        <div className="style-library-buttons">
          <Button type="button" variant="framed" size="sm"><Play/>自动播放</Button>
          <Button type="button" variant="framed" size="sm">跳过动画<SkipForward/></Button>
          <Button type="button" variant="framed" size="sm"><Languages/>EN</Button>
          <Button type="button" variant="framed" size="icon-sm" aria-label="交互配乐" aria-pressed><Volume2/></Button>
        </div>
      </section>
    </div>
  </section>;
}
