// Pick the exercise scenario (e.g. the 14-vehicle storyline or the 50/200-vehicle scale versions) and restart.
import { useEffect, useState } from "react";
import { send } from "../ws";
import { useStore } from "../store";

type Entry = { id: string; name: string; vehicles: number };

export function ScenarioSelect() {
  const current = useStore((s) => s.scenario?.id);
  const [list, setList] = useState<Entry[]>([]);
  useEffect(() => {
    fetch(`${location.protocol}//${location.hostname}:8787/api/scenarios`).then((r) => r.json()).then((d) => setList(d.scenarios ?? [])).catch(() => setList([]));
  }, [current]);
  if (!list.length) return null;
  return (
    <select className="ij-scenario mono" value={current ?? ""} title="Scenario: changing it restarts the exercise for everyone"
      onChange={(e) => {
        const id = e.target.value;
        if (id !== current && confirm(`Restart the exercise with "${list.find((x) => x.id === id)?.name}"?`)) send({ type: "reset", scenario: id });
        else e.target.value = current ?? "";
      }}>
      {list.map((s) => <option key={s.id} value={s.id}>{s.vehicles} vehicles · {s.name.replace(/ · \d+ vehicles$/, "")}</option>)}
    </select>
  );
}
