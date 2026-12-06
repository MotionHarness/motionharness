import {Sparkles} from 'lucide-react';
import {useStudioI18n} from '../../lib/i18n.js';

export function MarkerAiHint(){
 const {text}=useStudioI18n();
 return <p className="studio-marker-ai-hint"><Sparkles size={13}/><span>{text('AI 能看到备注及对应对象，用标记精确指定需要修改的内容。')}</span></p>;
}
