import { useMemo, type CSSProperties } from "react";
import MacReducedMotionTheme from "../../themes/MacReducedMotionTheme";
import BuiltInVisualAdapter from "../adapters/BuiltInVisualAdapter";
import ExternalVisualAdapter from "../adapters/ExternalVisualAdapter";
import type { VisualAdapterFrame } from "../contracts/visuals";
import type { ResolvedVisualSelection } from "../registry/visualSelection";

export default function VisualThemeHost({
  selection,
  frame,
}: {
  selection: ResolvedVisualSelection;
  frame: VisualAdapterFrame;
}) {
  const { visual } = selection;
  return (
    <>
      {
        <section className="visual-layer" key={selection.layerKey}>
          {selection.staticLyrics ? (
            <MacReducedMotionTheme
              text={frame.text}
              title={frame.track.title}
            />
          ) : visual.source === "builtin" ? (
            <BuiltInVisualAdapter id={visual.builtinId} frame={frame} />
          ) : (
            <ExternalVisualAdapter
              key={selection.instanceKey}
              visual={visual}
              frame={frame}
            />
          )}
        </section>
      }
      {selection.standaloneLyrics && (
        <LyricGather key={frame.text} text={frame.text} />
      )}
    </>
  );
}

// Unchanged host lyric animation, moved out of App with its original DOM/CSS.
function LyricGather({ text }: { text: string }) {
  const characters = useMemo(
    () =>
      [...text].map((character, index) => {
        if (character === " ")
          return { character, index, space: true, tx: 0, ty: 0, rotation: 0 };
        const angle = Math.random() * Math.PI * 2;
        const distance = 120 + Math.random() * 180;
        return {
          character,
          index,
          space: false,
          tx: Math.cos(angle) * distance,
          ty: Math.sin(angle) * distance,
          rotation: (Math.random() - 0.5) * 90,
        };
      }),
    [text],
  );
  if (!text) return null;
  return (
    <div className="lyric-overlay lyric-gather" aria-live="polite">
      {characters.map((item) =>
        item.space ? (
          <span key={item.index}> </span>
        ) : (
          <span
            key={item.index}
            className="lyric-char"
            style={
              {
                "--tx": `${item.tx}px`,
                "--ty": `${item.ty}px`,
                "--rot": `${item.rotation}deg`,
                animationDelay: `${item.index * 0.03}s`,
              } as CSSProperties
            }
          >
            {item.character}
          </span>
        ),
      )}
    </div>
  );
}
