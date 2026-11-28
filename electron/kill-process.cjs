"use strict";

// Action « tuer un processus » (outils système, ports locaux).
// Aucun processus externe : `process.kill(pid)` (SIGTERM sous macOS/Linux ; sous Windows,
// Node appelle TerminateProcess, donc arrêt immédiat, comme l'ancien `taskkill /PID <pid> /F`).
// Les refus (PID protégé, absent de la liste des ports) sont décidés avant, dans system-ipc.cjs.
// Comme avant, une erreur (processus disparu, accès refusé) remonte à l'appelant.

async function killProcess(pid, { kill = process.kill.bind(process) } = {}) {
  const numPid = Number(pid);
  if (!Number.isInteger(numPid) || numPid <= 4) throw new Error("PID invalide");
  kill(numPid);
}

module.exports = { killProcess };
