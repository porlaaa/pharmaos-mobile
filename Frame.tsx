import { useRef } from "react";
import { ActivityIndicator, Text } from "react-native";
import { WebView } from "react-native-webview";
import { File, Paths } from "expo-file-system";
import { shareAsync } from "expo-sharing";
import { printAsync } from "expo-print";
import { randomUUID } from "expo-crypto";
import bundle from "./management.json";
import type { FrameProps } from "./Management";

export async function output(action: string, text: string) {
  if (action === "print") return printAsync({ html: text });
  const file = new File(Paths.cache, "PharmaOS-" + randomUUID() + ".csv");
  try {
    file.writeSync(text); // write() is asynchronous and could lose the race with sharing
    await shareAsync(file.uri, {
      mimeType: "text/csv",
      UTI: "public.comma-separated-values-text",
    });
  } finally {
    if (file.exists) file.delete();
  }
}
const source = { html: bundle.html, baseUrl: "https://mobile.invalid/" };
export default function Frame({ receive, lost }: FrameProps) {
  const ref = useRef<WebView<unknown>>(null);
  return (
    <WebView<unknown>
      ref={ref}
      source={source}
      style={{ flex: 1 }}
      originWhitelist={["*"]}
      onShouldStartLoadWithRequest={({ url }) =>
        url === "about:blank" || url === source.baseUrl
      }
      allowFileAccess={false}
      javaScriptCanOpenWindowsAutomatically={false}
      incognito
      startInLoadingState
      renderLoading={() => <ActivityIndicator />}
      onRenderProcessGone={lost}
      onContentProcessDidTerminate={lost}
      renderError={() => <Text>เปิดหน้าบริหารไม่ได้ กรุณากลับแล้วลองใหม่</Text>}
      onMessage={(event) =>
        void receive(event.nativeEvent.data, (reply) => {
          const data = JSON.stringify(reply).replace(/</g, "\\u003c");
          ref.current?.injectJavaScript(
            'window.dispatchEvent(new MessageEvent("message",{data:' +
              data +
              "}));true;",
          );
        })
      }
    />
  );
}
