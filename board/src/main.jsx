import { createRoot } from "react-dom/client";
import "../../ingest/cmd/api/web/style.css";
import "./board.css";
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
const pages = { terminal, company: terminal, dashboard: terminal, alerts: terminal, answers: DEMO && <Answers /> };

createRoot(document.getElementById("root")).render(<><Notifier />{pages[page] || <Landing />}</>);
