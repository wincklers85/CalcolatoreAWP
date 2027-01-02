# AWP Manager 2.0

Dashboard, allarmi e impostazioni condividono `dashboard.html` e gli asset `awp-v2-*`.
La pagina di caricamento esistente pubblica l'Excel e il manifest con un commit atomico.

## Diagnostica
- Si considerano solo apparecchi esplicitamente attivi, escludendo ferie, manutenzione, blocchi e sospensioni. Il riferimento temporale è il sinottico più recente leggibile, non la data corrente; se il file più recente fallisce, nessun risultato è presentato come aggiornato.
- `CNTTOTIN` e `CNTTOTOT` sono contatori cumulativi in centesimi. Intervalli con azzeramento, spostamento, data non avanzata o intervallo eccessivo non vengono usati per inferire guasti.
- Un fermo è sospetto quando nuove letture mostrano IN e OUT immutati dopo un intervallo in movimento, per almeno 20 ore (modificabile). Un'uscita netta nell'ultimo intervallo in movimento >= capacità nominale configurata (default 400 €) indica solo possibile refill. Non si stima il saldo reale del dispositivo.
- Più apparecchi fermi nello stesso locale suggeriscono un controllo comune; una lettura vecchia (>48 ore rispetto al sinottico) è separata dai fermi confermati dai contatori; nessuna diagnosi certa di gettoniera, schermo o hopper senza sopralluogo.
- Vengono analizzati gli ultimi 18 sinottici unici datati (configurabile). Nessuna previsione di vincite o comportamento futuro.

## Configurazione
`Dati/zone.json` contiene zone, responsabili e regole. `Dati/PDV-e-ESATTORI.json` conserva i campi legacy, aggiunge ZONA e mantiene ESATTORE coerente. `Dati/esattori.json` conserva l'array legacy. Il salvataggio confronta le versioni lette con GitHub e pubblica i tre file in un solo commit senza force push. Usare un token fine-grained limitato al repository, Contents read/write; non viene memorizzato. La repository è pubblica: non pubblicare dati riservati.

## Test
`node tests/diagnostics.test.cjs` verifica refill, guasto, lettura non avanzata, reset, ferie, lettura obsoleta, contatore mancante, spostamento e deduplicazione archivio.
