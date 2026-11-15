import { useMemo, useState } from "react";
import styles from "./title.module.css";
import type { MhComponentRenderProps } from "@motionharness/sdk";
import type { TitleData } from "./defaults";
export function TitleView({ data, time, mode }: MhComponentRenderProps<TitleData>) {
  const [clicks, setClicks] = useState(0);
  const letters = useMemo(() => data.title.split("").map((letter, index) => <span key={index}>{letter}</span>), [data.title]);
  return <section className="mh-source-title" style={{ background: data.color, transform: `scale(${data.scale})` }}>
    <h1 className={styles.title} data-testid="title">{letters}</h1><p data-testid="time">Frame {time.toFixed(2)}</p>
    {mode === "editor" && <button data-testid="counter" onClick={() => setClicks(value => value + 1)}>Clicks {clicks}</button>}
  </section>;
}
