import { useEffect, useState } from "react";
import { api, apiEnabled } from "./api-client.js";

// The shop name printed anywhere in the app comes from "store information" in the settings.
export function useShopName() {
  const [name, setName] = useState("");
  useEffect(() => {
    if (!apiEnabled()) return undefined;
    let alive = true;
    api("/settings")
      .then((data) => { if (alive) setName(String(data?.store?.store_name || "").trim()); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);
  return name;
}
