import {useState} from 'react';
import {ArrowRight, Bookmark, LogIn, Pause, Play, Square} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {ButtonGroup} from '@motionharness/ui/button-group';
import {LanguageMenu} from '@motionharness/ui/language-menu';
import {Panel} from '@motionharness/ui/panel';
import {UiProvider, UiSurface} from '@motionharness/ui/provider';

const templateTypes = ['全部模板', 'Standard', 'Pro'];

export function WhiteButtons() {
  const [language, setLanguage] = useState<'zh-CN'|'en'>('zh-CN');
  const [favorite, setFavorite] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [templateType, setTemplateType] = useState(templateTypes[0]);

  return <UiProvider theme="light"><UiSurface><Panel asChild>
    <section className="style-library-white-buttons" aria-labelledby="white-buttons-title">
      <h2 id="white-buttons-title">白底按钮</h2>
      <dl>
        <div>
          <dt>普通操作</dt>
          <dd><Button type="button" variant="outline" aria-pressed={favorite} onClick={() => setFavorite(value => !value)}>
            <Bookmark size={15}/>{favorite ? '取消收藏' : '收藏模板'}
          </Button></dd>
        </div>
        <div>
          <dt>工具栏图标</dt>
          <dd className="style-library-buttons">
            <Button type="button" variant="framed" size="icon-sm" aria-label={playing ? '暂停体验' : '播放体验'} onClick={() => setPlaying(value => !value)}>
              {playing ? <Pause size={14}/> : <Play size={14}/>}
            </Button>
            <Button type="button" variant="framed" size="icon-sm" aria-label="结束体验" onClick={() => setPlaying(false)}><Square size={12}/></Button>
          </dd>
        </div>
        <div>
          <dt>筛选选中</dt>
          <dd><ButtonGroup variant="segmented" size="sm" aria-label="模板类型">
            {templateTypes.map(type => <Button type="button" variant="ghost" key={type} aria-pressed={templateType === type} onClick={() => setTemplateType(type)}>{type}</Button>)}
          </ButtonGroup></dd>
        </div>
        <div>
          <dt>导航下拉</dt>
          <dd><LanguageMenu label="网站语言" value={language} onValueChange={setLanguage}/></dd>
        </div>
        <div>
          <dt>登录入口</dt>
          <dd><Button type="button" variant="outline" className="style-library-login">
            <span><LogIn size={20}/>选择登录方式</span><ArrowRight size={18}/>
          </Button></dd>
        </div>
      </dl>
    </section>
  </Panel></UiSurface></UiProvider>;
}
