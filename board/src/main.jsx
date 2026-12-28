import { createRoot } from "react-dom/client";
import "@fontsource-variable/fraunces/opsz.css";
import "@fontsource/ibm-plex-mono/latin-300.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-500.css";
import "../../ingest/cmd/api/web/style.css";
import "./board.css";
import { Account, Sync } from "./account.jsx";
import { Answers } from "./answers.jsx";
import { Landing } from "./landing.jsx";
import { Terminal } from "./terminal.jsx";
import { DEMO } from "./ui.jsx";
import { Notifier } from "./watch.jsx";

// The app has real addresses (/terminal, /company/JBL); the demo is one file, so it uses ?page=terminal and ?t=JBL.
const query = new URLSearchParams(location.search);
const [path, arg] = location.pathname.split("/").slice(1).map(decodeURIComponent);
const page = DEMO ? query.get("page") ?? (query.has("t") || query.has("company") ? "terminal" : "") : path;
const ticker = query.get("t") ?? query.get("company") ?? (page === "company" ? arg : null);
const terminal = <Terminal start={ticker} />;
const pages = { terminal, company: terminal, dashboard: terminal, alerts: terminal, answers: DEMO && <Answers />, account: <Account /> };

createRoot(document.getElementById("root")).render(<><Notifier /><Sync />{pages[page] || <Landing />}</>);
