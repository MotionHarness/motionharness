import {useState} from 'react';
import {ArrowRight, Bookmark, ChevronDown, Globe, LogIn, Pause, Play, Square} from 'lucide-react';
import {DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger} from '@motionharness/ui/dropdown-menu';
import {Panel} from '@motionharness/ui/panel';
import {UiProvider, UiSurface} from '@motionharness/ui/provider';
import '../../studio/src/template-community/templates.css';

const templateTypes = ['全部模板', 'Standard', 'Pro'];

export function WhiteButtons() {
  const [language, setLanguage] = useState('中文');
  const [favorite, setFavorite] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [templateType, setTemplateType] = useState(templateTypes[0]);

  return <UiProvider theme="light"><UiSurface><Panel asChild>
    <section className="style-library-white-buttons" aria-labelledby="white-buttons-title">
      <h2 id="white-buttons-title">白底按钮</h2>
      <dl>
        <div>
          <dt>普通操作</dt>
          <dd><button type="button" className="hub-button" aria-pressed={favorite} onClick={() => setFavorite(value => !value)}>
            <Bookmark size={15}/>{favorite ? '取消收藏' : '收藏模板'}
          </button></dd>
        </div>
        <div>
          <dt>工具栏图标</dt>
          <dd className="style-library-buttons">
            <button type="button" className="hub-play" aria-label={playing ? '暂停体验' : '播放体验'} onClick={() => setPlaying(value => !value)}>
              {playing ? <Pause size={14}/> : <Play size={14}/>}
            </button>
            <button type="button" className="hub-stop" aria-label="结束体验" onClick={() => setPlaying(false)}><Square size={12}/></button>
          </dd>
        </div>
        <div>
          <dt>筛选选中</dt>
          <dd><div className="hub-filters" role="group" aria-label="模板类型">
            {templateTypes.map(type => <button type="button" key={type} aria-pressed={templateType === type} onClick={() => setTemplateType(type)}>{type}</button>)}
          </div></dd>
        </div>
        <div>
          <dt>导航下拉</dt>
          <dd><DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <button type="button" className="style-library-language" data-mh-ui-button="navigation" aria-label={`网站语言，${language}`}>
                <Globe size={15}/>{language}<ChevronDown size={12}/>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" sideOffset={8}>
              <DropdownMenuRadioGroup value={language} onValueChange={setLanguage}>
                <DropdownMenuRadioItem value="中文">中文</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="English">English</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu></dd>
        </div>
        <div>
          <dt>登录入口</dt>
          <dd><button type="button" className="style-library-login" data-mh-ui-button="card">
            <span><LogIn size={20}/>选择登录方式</span><ArrowRight size={18}/>
          </button></dd>
        </div>
      </dl>
    </section>
  </Panel></UiSurface></UiProvider>;
}
