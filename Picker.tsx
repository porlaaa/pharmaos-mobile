import { useState } from "react";
import { FlatList, Modal, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useSettled } from "./Confirm";

export type Choice = [value: string, label: string];
export type Picking = {
  title: string;
  choices: Choice[];
  partial: boolean; // There are more than the page has loaded.
  selected: string;
  done: (value?: string) => void;
};

/** True when a number in the word is not part of a longer number: 5 in 5 mg, not in 25 mg. */
function standsAlone(text: string, word: string) {
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
    const cutBefore = /^\d/.test(word) && /[\d.]/.test(text.charAt(at - 1));
    const cutAfter = /\d$/.test(word) && /\d/.test(text.charAt(at + word.length));
    if (!cutBefore && !cutAfter) return true;
  }
  return false;
}
/** Every word typed must appear in the name, in any order. "5 mg" lists 5 mg before 25 mg. */
export function search(choices: Choice[], query: string) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const exact: Choice[] = [], partial: Choice[] = [];
  for (const choice of choices) {
    const text = choice[1].toLowerCase();
    // A pack of 500 must not come before the strength of 500 mg.
    const name = text.replace(/\s*\([^()]*\)$/, "");
    if (words.every((word) => standsAlone(name, word))) exact.push(choice);
    else if (words.every((word) => text.includes(word))) partial.push(choice);
  }
  return [...exact, ...partial];
}

/** Searchable list for selects that are too long for the system menu. */
export default function Picker({ picking }: { picking?: Picking }) {
  return (
    <Modal visible={!!picking} animationType="slide" onRequestClose={() => picking?.done()}>
      {picking && <List {...picking} />}
    </Modal>
  );
}

function List({ title, choices, partial, selected, done }: Picking) {
  const [query, setQuery] = useState("");
  const settled = useSettled(choices);
  return (
    <SafeAreaView style={s.page}>
      <View style={s.head}>
        <Text accessibilityRole="header" style={s.title}>
          {title}
        </Text>
        <Pressable accessibilityRole="button" onPress={() => done()} style={s.close}>
          <Text style={s.closeLabel}>ปิด</Text>
        </Pressable>
      </View>
      <TextInput
        accessibilityLabel={"ค้นหา" + title}
        placeholder="พิมพ์บางคำของชื่อหรือหน่วย"
        value={query}
        onChangeText={setQuery}
        autoCapitalize="none"
        autoCorrect={false}
        style={s.search}
      />
      <FlatList
        data={search(choices, query)}
        extraData={settled}
        keyExtractor={([value]) => value}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        ListEmptyComponent={
          <Text style={s.empty}>
            {partial
              ? `ไม่พบใน ${choices.length} รายการล่าสุด ถ้าเก่ากว่านั้น ให้ปิดหน้านี้แล้วใช้ช่องค้นหาที่อยู่เหนือรายการ`
              : "ไม่พบรายการที่ตรงกับคำค้น"}
          </Text>
        }
        renderItem={({ item: [value, label] }) => (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: value === selected }}
            disabled={!settled}
            onPress={() => done(value)}
            style={s.item}
          >
            <Text style={[s.text, value === selected && { fontWeight: "700" }]}>
              {(value === selected ? "✓ " : "") + label}
            </Text>
          </Pressable>
        )}
      />
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: "#f2f7f6" },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 18, paddingTop: 12 },
  title: { flex: 1, fontSize: 22, fontWeight: "700", color: "#103634" },
  close: { minHeight: 44, justifyContent: "center", paddingLeft: 18 },
  closeLabel: { fontSize: 16, fontWeight: "700", color: "#075f57" },
  search: {
    margin: 18,
    marginTop: 8,
    padding: 12,
    borderWidth: 1,
    borderColor: "#a3beba",
    borderRadius: 10,
    backgroundColor: "white",
    fontSize: 16,
    color: "#103634",
  },
  empty: { padding: 18, fontSize: 16, color: "#405e5b" },
  item: { minHeight: 48, justifyContent: "center", paddingHorizontal: 18, paddingVertical: 12, borderTopWidth: 1, borderColor: "#dceeea", backgroundColor: "white" },
  text: { fontSize: 16, color: "#103634" },
});
