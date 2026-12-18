"use client";

import { useEffect, useState } from "react";

// Pages are pre-rendered at build time, so a plain new Date().getFullYear()
// shows the year of the last deploy. Render that year first (server and
// client agree, so no hydration mismatch), then switch to the visitor's
// current year in the browser.
const BUILD_YEAR = new Date().getFullYear();

export default function CurrentYear() {
  const [year, setYear] = useState(BUILD_YEAR);
  useEffect(() => {
    setYear(new Date().getFullYear());
  }, []);
  return <>{year}</>;
}
