# Fleet — proposta di architettura informativa

Stato: proposta da validare prima del redesign. Il prototipo attuale è un inventario di schermate, non la navigazione definitiva.

## Obiettivo

Rispondere rapidamente a tre domande: cosa richiede il mio intervento, su cosa sta lavorando la fleet e come procede il lavoro di un repository. Dalla risposta si passa al dettaglio e all'azione pertinente senza perdere il contesto.

## Modello e contesto

- **Repository**: contesto di lavoro selezionabile. Ogni repo ha una sola **Board**; tracker e code host possono essere diversi.
- **Card**: lavoro nel tracker; può avere un padre, figli, PR e zero o più run.
- **Run**: esecuzione di un workflow per una card o un insieme di card; ha step, eventuali round, log e una macchina.
- **Macchina**: runner fisico o virtuale che può eseguire run di più repo.
- **PR**: appartiene al code host e può essere collegata a una o più card; il suo stato non sostituisce quello della card.

Il selettore in alto indica sempre il perimetro: **Tutti i repository** o uno specifico. L'opzione globale mostra solo dati autorizzati; la Board richiede un repo. Le macchine sono condivise, ma i dettagli dei run rispettano il perimetro selezionato. Ritorno e collegamenti mantengono repo, filtri e provenienza.

## Navigazione proposta

```text
Selettore: tutti i repository / repository specifico

Panoramica    Cosa richiede attenzione e cosa sta accadendo
Board         Card e PR del repository selezionato
Run           Esecuzioni, gruppi e stato dei workflow
Macchine      Runner, disponibilità e run collegati
Impostazioni  Connessioni, accesso e permessi
```

La navigazione descrive oggetti e obiettivi stabili. Workflow e step sono dettagli di un run; approvazioni e domande sono attività nel contesto del run; comandi e chat sono cronologia e azioni nel run. Non sono sezioni indipendenti. La ricerca globale trova repository, card, run e macchine nei limiti del perimetro autorizzato.

## Destinazioni e contenuti

### Panoramica

Prima **Aspettano te**, con motivo, repository, card, macchina e azione di apertura. Seguono run attivi, macchine non disponibili e riepilogo di attività. I dati globali sono aggregati solo dai repo visibili; con un repo selezionato si restringono a esso. Ogni elemento apre il suo contesto, senza mostrare azioni non autorizzate.

### Board

Una sola board per repo, con colonne dagli stati del tracker. La gerarchia usa righe padre espandibili: le card figlie restano nella colonna del proprio stato. Una card senza gerarchia resta visibile come elemento autonomo; se il provider non espone gerarchia, la board è piatta. Ricerca e filtri per assegnatario, etichette e attività Fleet si applicano ai dati disponibili. Se un filtro nasconde un padre necessario a capire il risultato, lo si mantiene come contesto, indicando che è fuori filtro.

La card mostra titolo, identificativo e indicatori sintetici di run e PR. Il dettaglio mostra stato, gerarchia, link al tracker, PR collegate e run con macchina e stato. Aprendo un run si entra nel relativo dettaglio; tornando indietro si conserva la board. Le azioni della card dipendono da capacità e permessi del tracker; in alternativa si apre la fonte.

### Run

Una lista unica, filtrabile per stato, repo, workflow e macchina; raggruppamento facoltativo per macchina, repo, workflow o stato. Gli aggregati rispettano filtri e selezione: progress su unità, non media di percentuali; token ignoti indicati separatamente. La pagina del run riunisce riepilogo e cronologia, albero del workflow, step/round, evidenze e chat. Il dettaglio di uno step è un livello interno, con esito, durata, token, handoff e log disponibili. I child di un fan-out mantengono il collegamento al padre.

Domande e approvazioni compaiono in evidenza nel run interessato; il contesto della PR e il commit da approvare sono visibili prima di agire. La cronologia mostra l'esito reale di messaggi e comandi: in coda, consegnato, completato, rifiutato o scaduto, secondo il caso. Un comando ricevuto non implica effetto completato.

### Macchine

Elenco delle macchine con presenza, versione, capacità, ultimo contatto e run visibili. Il dettaglio collega ai run autorizzati; una macchina offline mantiene l'ultimo stato noto con ora e provenienza. Un protocollo non supportato è riconoscibile ed escluso dagli aggregati che non può alimentare. Nel primo incremento la vista è in sola lettura.

### Impostazioni

Connessioni a tracker e code host, informazioni sull'hub e, per chi è autorizzato, permessi per repo. Login hosted e sessione scaduta sono flussi di accesso, non una destinazione operativa; localhost segue la modalità locale. I grant `view`, `transcript`, `control`, `launch`, `approve` restano distinti. Un repository senza grant non compare.

## Percorsi principali

1. **Intervenire**: Panoramica → attesa → run → domanda o approvazione → invio → esito effettivo. Se lo stato cambia, mostrare il nuovo stato e il rifiuto senza fingere successo.
2. **Lavoro → esecuzione**: seleziona repo → Board → card → run → workflow → step → evidenza. Breadcrumb e ritorno conservano la provenienza.
3. **Esecuzione → lavoro**: Panoramica o Run → run → card e PR → tracker o code host. Le fonti possono essere diverse.
4. **Indagare la fleet**: Run → raggruppa per macchina → macchina → run; oppure Macchine → macchina → run. Gli aggregati non duplicano i run.
5. **Cambiare contesto**: seleziona un altro repo → resti nella destinazione se applicabile, con dati e filtri validi per il nuovo contesto. Da “tutti” a Board si richiede un repo.

## Stati trasversali

- **Vuoto**: distinguere repo senza card, nessun risultato dei filtri, nessun runner e nessun run; proporre il passo pertinente.
- **Dati parziali o vecchi**: mostrare ultimo aggiornamento e fonte; non presentare una cache come dato corrente. Token misurati, stimati e ignoti sono distinti; tempi assenti non sono inventati.
- **Provider o hub non disponibili**: spiegare cosa manca, conservare l'ultimo dato valido con età e offrire un ritorno o nuovo tentativo dove possibile.
- **Autorizzazioni**: nascondere le azioni non autorizzate secondo la card applicabile; distinguere capacità non supportate dal provider e dati non disponibili. Non esporre repo non autorizzati.
- **Tastiera e accessibilità**: navigazione completa da tastiera, focus evidente, struttura semantica, etichette e stati comunicati anche senza colore; gerarchia espandibile annunciata.

## Mappa delle card

| Ambito | Card | Destinazione |
| --- | --- | --- |
| Shell, panoramica, macchine, vuoti ed errori | #887 | Panoramica, Macchine e stati trasversali |
| Run, workflow, step e round | #888 | Run → dettaglio |
| Gruppi e aggregati | #889 | Run → raggruppa |
| Login e grant | #892, #893 | Accesso e Impostazioni |
| Comandi, domande, approvazioni, chat, offline | #894–#899 | Run → dettaglio / cronologia; attese in Panoramica |
| Board, card, PR e collegamenti | #903 | Board ↔ dettaglio run |
| Brand kit | #881 | Tutte le destinazioni |

## Revisione con Astra

Astra conferma la separazione fra vista Fleet globale, repository selezionato e amministrazione. Segnala che la gerarchia deve supportare più epiche, card indipendenti e padri in stati diversi, contando ogni card una sola volta. Propone anche una variante per colonne: mostrare il percorso del padre come contesto sopra i figli nella loro colonna. La proposta principale mantiene le righe espandibili richieste nel prototipo; il confronto fra le due varianti resta aperto alla validazione.

Il mapping delle card a un repository non va dato per scontato: un tracker può servire più repo e una card può non esporre un repository. In questi casi serve una regola esplicita di associazione o uno stato “associazione da definire”, senza attribuzioni inventate.

## Incrementi e punti da validare

- **Primo incremento**: navigazione, panoramica, run, gruppi, macchine e stati in sola lettura; capacità Board e fonti da definire dopo validazione. Non promettere accesso o azioni ancora non disponibili.
- **Successivi**: login hosted, grant, comandi, risposte, review e chat secondo #892–#899. Un'azione appare solo quando supportata e autorizzata.
- **Da validare**: perimetro “tutti i repository”; board gerarchica a righe per padre o per colonne con contesto del padre; collocazione delle attese in Panoramica e nel run; ampiezza della Board nel primo incremento; disponibilità reale di link, gerarchie e azioni per ciascun provider.

## Verifica UX proposta

Con dati rappresentativi, far svolgere senza istruzioni quattro compiti: trovare e risolvere un'attesa, risalire da una card al run e alla PR, trovare un runner offline e cambiar repo senza confondere i dati. Osservare percorso, deviazioni, tempo e comprensione del perimetro; includere tastiera, dati mancanti e permessi limitati. Verificare anche la gerarchia su una board con padri in stati diversi e su un tracker senza gerarchia.

## Decisioni e reference di design

Le seguenti scelte orientano il prototipo e saranno tradotte nelle card solo dopo la validazione della UI.

### Scelte richieste o approvate

- Un selettore di repository; una sola **Board** per ogni repository. La vista globale è separata dal contesto del repo.
- Board organizzata per stato, con gerarchia di card quando disponibile; in sua assenza vista piatta. Il trattamento preciso della gerarchia resta da validare sul prototipo.
- Architettura proposta: Panoramica, Board, Run, Macchine e Impostazioni; workflow e step nel run. L'utente ha chiesto di provarla nel prototipo.
- Direzione composita approvata: chiarezza e densità di Linear, riferimenti operativi di Vercel/Langfuse, estetica e gestione delle attese ispirate ai portfolio seguenti. La resa finale resta da validare.
- Identità pair: [brand guide](../../../packages/brand/BRAND.md), logo, Plus Jakarta Sans, blu/teal e pillar Alignment, Precision e Flow. L'estensione dei controlli è proposta in [brand-dashboard-proposal.css](brand-dashboard-proposal.css), non ancora nel package di produzione.

### Reference considerate

| Reference | Applicazione proposta | Limite |
| --- | --- | --- |
| [Linear — refresh UI](https://linear.app/changelog/2026-03-12-ui-refresh) e [board](https://linear.app/docs/board-layout) | Navigazione coerente, gerarchia visiva, densità e filtri. | L'app pair deve esprimere il proprio brand. |
| [GitHub Projects — gerarchia](https://github.blog/changelog/2026-03-05-hierarchy-view-improvements-and-file-uploads-in-issue-forms/) | Relazioni padre/figlio e assenza di duplicati nella board. | Capacità e gerarchia variano secondo il tracker. |
| [Vercel Observability](https://vercel.com/docs/observability) | Passaggio da panoramica operativa a log e dettagli. | Adattare ai run degli agenti. |
| [Langfuse — walkthrough](https://www.youtube.com/watch?v=THfB4p2xCFY) | Esplorazione di run, step, evidenze e costi. | Non trasformare la panoramica in un debugger. |
| [Resq.io — Behance](https://www.behance.net/gallery/244219529/Resqio-AI-Powered-Management-Platform) | Gerarchia operativa e atmosfera della panoramica. | Concept visivo; non è evidenza di usabilità. |
| [AI Workflow Dashboard — Dribbble](https://dribbble.com/shots/27350301-AI-Workflow-Dashboard-UI-UX-SaaS-Platform) | Attività recenti e coda di interventi umani. | Concept visivo. |
| [AgentFlow AI — Dribbble](https://dribbble.com/shots/27957512-AgentFlow-AI-AI-Workflow-Automation-Dashboard) | Contesto delle approvazioni e passaggio da attesa a decisione. | Concept con dati dimostrativi. |
| [Nexora Studio — Behance](https://www.behance.net/gallery/253989239/Nexora-Studio-Workflow-Automation-Dashboard) | Lista di workflow e connessioni. | Concept visivo. |
| [Error & Risk Alerts — Dribbble](https://dribbble.com/shots/27030743-AI-Automation-Dashboard-Error-Risk-Alerts) | Dettaglio contestuale di step falliti ed errori. | Concept visivo. |
| [Base UI](https://base-ui.com/) e [shadcn/ui](https://ui.shadcn.com/) | Reference per comportamenti e presentazione dei controlli da adattare ai token pair. | Non è stata adottata alcuna dipendenza: compatibilità e accessibilità restano da verificare. |

### Traduzione dei pillar nei controlli

- **Alignment**: esplicitare il contesto selezionato e il risultato delle azioni.
- **Precision**: etichette, stato e provenienza riconoscibili, anche senza affidarsi al solo colore.
- **Flow**: controlli prevedibili, tastiera e focus visibile, conservazione del contesto durante la navigazione.

I selettori del prototipo hanno un trigger allineato al brand e mantengono il menu nativo; il comportamento definitivo e l'eventuale adozione di primitive dedicate sono da validare durante il refinement.
