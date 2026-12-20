import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import { dzd } from "../pos-utils.js";
import { buildTickerCopies } from "../debt-ticker-copies.js";

// Bottom bar with customer debts that scrolls continuously from right to left.
// The list is repeated until one copy is wider than the visible bar, so no gap appears at the loop point.
export default function DebtTicker({ customers, onSelect }) {
  // One ticker copy must be wider than the visible bar, otherwise a gap appears at the loop point.
  // The copy is repeated until it holds enough items for the measured width (150px is a safe lower bound per item).
  const viewportRef = useRef(null);
  const trackRef = useRef(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = viewportRef.current;
    if (!el) return undefined;
    const update = () => setWidth(el.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const copies = useMemo(() => buildTickerCopies(customers, width), [customers, width]);
  // Constant speed (about 70px per second): the loop length follows the rendered copy width.
  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const copyWidth = track.scrollWidth / 2;
    const seconds = Math.min(120, Math.max(20, copyWidth / 70));
    track.style.setProperty("--ticker-duration", seconds + "s");
  }, [copies]);
  return (
  <section className="posDebtTicker" dir="rtl">
    <div className="posDebtTickerLabel">
      ديون العملاء
    </div>

    <div className="posDebtTickerViewport" ref={viewportRef}>
      {customers.length > 0 ? (
        <div className="posDebtTickerTrack" ref={trackRef}>
          {copies.concat(copies).map((c, index) => (
            <button
              type="button"
              className="posDebtTickerItem"
              key={`${c.id || c.name}-${index}`}
              onClick={() => {
                onSelect(c);
              }}
            >
              <span className="posDebtTickerName">{c.name}</span>
              <strong className="posDebtTickerAmount">
                {dzd(c.balance)}
              </strong>
            </button>
          ))}
        </div>
      ) : (
        <div className="posDebtTickerEmpty">
          لا توجد حسابات دين حاليًا
        </div>
      )}
    </div>
  </section>
  );
}
