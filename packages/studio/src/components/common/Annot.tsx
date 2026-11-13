import type {HTMLAttributes} from 'react';
import {Annotation} from '@motionharness/ui/decoration';
import {useStudioI18n} from '../../lib/i18n.js';

/** A decorative guide annotation. It is set in the other language on purpose —
 * English in the Chinese interface, Chinese in the English one — so it reads as
 * ornament rather than as a label to act on. Never interactive. */
export function Annot({en,zh,className,children,...props}:{en:string;zh:string}&HTMLAttributes<HTMLSpanElement>){
 const {locale}=useStudioI18n(),english=locale!=='en';
 return <Annotation {...props} aria-hidden="true" lang={english?'en':'zh-CN'} className={['studio-annot',className].filter(Boolean).join(' ')}>{english?en:zh}{children}</Annotation>;
}
