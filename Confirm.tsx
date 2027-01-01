import { useEffect, useRef, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

export type Question = {
  title: string;
  confirm: string;
  cancel?: string;
  /** Confirming loses work. The way back becomes the main button. */
  danger?: boolean;
  facts?: [label: string, value: string][];
  /** Each entry of `detail` is a line of its own. */
  lines?: { name: string; detail: string[]; amount: string }[];
  total?: string;
};
export type Asked = Question & { answer: (accepted: boolean) => void };

const SETTLE_MS = 600;
/**
 * False until a sheet has been on the screen for a moment. The second half of a
 * double tap must not land on an answer that the user has not read yet.
 */
export function useSettled(sheet: unknown) {
  const [settled, setSettled] = useState<unknown>();
  useEffect(() => {
    if (!sheet) return;
    const timer = setTimeout(() => setSettled(sheet), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [sheet]);
  return !!sheet && settled === sheet;
}

/** Names may hold line breaks. Enough of them would push the goods off the screen. */
export const oneLine = (text: unknown) => String(text ?? "").replace(/[\s\x85]+/g, " ");

/** Full-screen question over the shared pages. `Alert` does nothing on Expo Web. */
export default function Confirm({ asked }: { asked?: Asked }) {
  // The sheet stays mounted while it slides away. Keep its last content.
  const last = useRef(asked);
  if (asked) last.current = asked;
  const shown = last.current;
  const cancel = () => asked?.answer(false);
  const waiting = !useSettled(asked);
  return (
    <Modal visible={!!asked} animationType="slide" onRequestClose={cancel}>
      <SafeAreaView style={s.page}>
        <ScrollView contentContainerStyle={s.body}>
          <Text accessibilityRole="header" style={s.title}>
            {shown?.title}
          </Text>
          {shown?.facts?.map(([label, value]) => (
            <View key={label}>
              <Text style={s.caption}>{label}</Text>
              <Text style={s.value}>{oneLine(value)}</Text>
            </View>
          ))}
          {shown?.lines?.map((line, index) => (
            <View key={index} style={s.line}>
              <Text style={s.value}>{oneLine(line.name)}</Text>
              <View style={s.row}>
                <Text style={[s.caption, { flex: 1 }]}>{line.detail.map(oneLine).join("\n")}</Text>
                <Text style={s.value}>{oneLine(line.amount)}</Text>
              </View>
            </View>
          ))}
        </ScrollView>
        <View style={s.footer}>
          {!!shown?.total && (
            <View style={s.row}>
              <Text style={s.value}>ยอดรวม {shown.lines?.length} รายการ</Text>
              <Text style={s.title}>{shown.total}</Text>
            </View>
          )}
          <View style={{ flexDirection: shown?.danger ? "column-reverse" : "column", gap: 10 }}>
            <Pressable
              accessibilityRole="button"
              disabled={waiting}
              onPress={() => asked?.answer(true)}
              style={[s.button, shown?.danger ? s.light : s.main, waiting && s.waiting]}
            >
              <Text style={[s.label, { color: shown?.danger ? "#962e21" : "white" }]}>{shown?.confirm}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={waiting}
              onPress={cancel}
              style={[s.button, shown?.danger ? s.main : s.light, waiting && s.waiting]}
            >
              <Text style={[s.label, { color: shown?.danger ? "white" : "#075f57" }]}>
                {shown?.cancel ?? "กลับไปแก้ไข"}
              </Text>
            </Pressable>
          </View>
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: "#f2f7f6" },
  body: { padding: 18, gap: 14 },
  title: { fontSize: 22, fontWeight: "700", color: "#103634" },
  caption: { fontSize: 15, color: "#405e5b" },
  value: { fontSize: 16, fontWeight: "600", color: "#103634" },
  line: { backgroundColor: "white", borderRadius: 12, padding: 14, gap: 4 },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  footer: { padding: 18, gap: 10, borderTopWidth: 1, borderColor: "#dceeea", backgroundColor: "white" },
  button: { minHeight: 48, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  main: { backgroundColor: "#00665a" },
  light: { backgroundColor: "#dceeea" },
  waiting: { opacity: 0.55 },
  label: { fontSize: 16, fontWeight: "700" },
});
