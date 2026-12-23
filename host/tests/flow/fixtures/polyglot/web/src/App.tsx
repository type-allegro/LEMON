import { useState } from "react";
import { load } from "@/api/client";
// No file says what "~" is: this import is counted, not drawn.
import { theme } from "~/theme";

export function App() {
  const [items] = useState(load);
  return <p style={theme}>{items.length}</p>;
}
