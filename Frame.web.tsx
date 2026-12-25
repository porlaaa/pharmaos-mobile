import { useEffect, useRef, useState } from "react";
import bundle from "./management.json";
import type { FrameProps } from "./Management";
export async function output(action: string, text: string) {
  if (action === "print") {
    const win = window.open();
    if (!win) throw Error("เปิดหน้าพิมพ์ไม่ได้");
    win.document.write(text);
    win.document.close();
    win.print();
    return;
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  a.download = "PharmaOS.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
export default function Frame({ receive }: FrameProps) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [ready, set] = useState(false);
  useEffect(() => {
    function listener(e: MessageEvent) {
      if (e.source === ref.current?.contentWindow && typeof e.data === "string")
        void receive(e.data, (reply) =>
          ref.current?.contentWindow?.postMessage(reply, "*"),
        );
    }
    window.addEventListener("message", listener);
    set(true);
    return () => window.removeEventListener("message", listener);
  }, [receive]);
  return ready ? (
    <iframe
      title="บริหารร้าน"
      sandbox="allow-scripts allow-forms allow-modals"
      style={{ flex: 1, width: "100%", border: 0 }}
      ref={ref}
      srcDoc={bundle.html}
    />
  ) : null;
}
