import { partialPublication, summarizeResults, bulkOptionCount, bulkFailureNeedsReview, sameDetection, samePageNumber, visibleDetections, suppressFallback, shortcutAction } from "./services/teacherTools";
import { sequenceReport, auditPlan, mergeAuditPage, marginAnchors, cropBox, groupedNumbers, completeOptions, questionId, instructionOnlyPage } from "./services/sequenceAudit";
import EvaluationTemplates from "./EvaluationTemplates";
import {evaluationDraft} from "./services/evaluationTemplates";
import {reusableKey, reconcileKeys, enrichCropOptions} from "./services/retainedKey";
import {withLocalEvidence} from './services/mathEvidence';
import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import * as pdfjsLib from "pdfjs-dist";
import pdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  addPageToContext,
  applySolutionKeys,
  clearExamByPdf,
  deleteContext,
  deleteQuestion,
  getContextsByPdf,
  getQuestionsByPdf,
  saveContext,
  saveQuestion,
  updateContextTitle,
  updateQuestionContext,
  updateQuestionCorrectAnswer,
  updateQuestionNumber
} from "./db";
import "./styles.css";
import "./teacherCompact.css";
import { SHOW_DIAGNOSTICS } from "./presentationMode";
import StudentExamApp, {
  buildStudentPackage,
  openStudentPreview,
  slugifyExam
} from "./studentExam";
import PortalApp from "./portal";
import SolutionAnalysis from "./SolutionAnalysis";
import { ambiguousSolutionNumbers, draftSolutionDecision, selectedSolutionEvidence } from "./services/solutionAssignment";
import { nextUnsavedDetection, mapQuestionKey } from "./services/examNavigation";
import { platformService } from "./services/platformService";
import { getVisionPage, compareOfficialKey } from "./services/geminiVision";
import { mergeVisualDetections, shouldReviewExamPage, preferWideNativeCrop } from "./services/visualReview";
import { getOcrPageItems, scaleOcrItems, markOcrReview } from "./services/ocrPage";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;

const PORTAL_SESSION_KEY = "copacabana_portal_session_v1";
const EXAM_TARGET_KEY = "copacabana_exam_target_v1";


function AlternativeEditor({ alternatives, onApply }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState([]);
  const [count, setCount] = useState(5);
  useEffect(() => { setEditing(false); }, [alternatives]);
  function begin() {
    setDraft("ABCDE".split("").map(letter => alternatives.find(a => a.letter === letter)?.text || ""));
    setCount(alternatives.map(a => a.letter).sort().join("") === "ABCD" ? 4 : 5);
    setEditing(true);
  }
  return <div className="alternativesDetected">
    <strong>Opciones detectadas</strong>
    {!editing ? <>
      {alternatives.map(a => <div key={a.letter} className="alternativeRow"><span>{a.letter}</span><p>{a.text || "Texto detectado"}</p></div>)}
      <button type="button" className="secondaryButton" onClick={begin}>Editar alternativas</button>
    </> : <>
      <label className="fieldLabel">Cantidad de alternativas<select className="questionInput" value={count} onChange={e=>setCount(Number(e.target.value))}><option value={4}>4</option><option value={5}>5</option></select></label>
      {draft.slice(0,count).map((text,i)=><label key={i} className="fieldLabel">{"ABCDE"[i]}<textarea className="questionInput" rows={2} value={text} onChange={e=>setDraft(old=>old.map((v,j)=>i===j?e.target.value:v))}/></label>)}
      <p className="muted">Transcribe las alternativas tal como aparecen en la imagen. La clave se volverá a comprobar con el solucionario.</p>
      <button type="button" className="primaryButton" disabled={draft.slice(0,count).some(v=>!v.trim())} onClick={()=>{onApply(draft.slice(0,count).map((text,i)=>({letter:"ABCDE"[i],text:text.trim(),teacherEdited:true})));setEditing(false);}}>Guardar alternativas y reevaluar clave</button>
      <button type="button" className="secondaryButton" onClick={()=>setEditing(false)}>Cancelar edición</button>
    </>}
  </div>;
}

function normalizePdfText(value = "") {
  return String(value)
    .replace(/\u00A0/g, " ")
    .replace(/[º°]/g, "°")
    .replace(/[‐‑‒–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

function groupTextItemsIntoLines(items) {
  if (!items.length) return [];

  const heights = items
    .map((item) => item.height)
    .filter(Number.isFinite)
    .sort((a, b) => a - b);

  const medianHeight = heights.length
    ? heights[Math.floor(heights.length / 2)]
    : 10;

  const rowTolerance = Math.max(5, Math.min(9, medianHeight * 0.68));

  const sorted = [...items].sort((a, b) => {
    const dy = a.top - b.top;
    if (Math.abs(dy) > rowTolerance) return dy;
    return a.x - b.x;
  });

  const rows = [];

  for (const item of sorted) {
    if (!item.text) continue;

    let bestRow = null;
    let bestDistance = Infinity;

    for (const row of rows) {
      const distance = Math.abs(row.referenceTop - item.top);
      if (distance <= rowTolerance && distance < bestDistance) {
        bestRow = row;
        bestDistance = distance;
      }
    }

    if (!bestRow) {
      bestRow = { referenceTop: item.top, items: [] };
      rows.push(bestRow);
    }

    bestRow.items.push(item);
    bestRow.referenceTop =
      bestRow.items.reduce((sum, current) => sum + current.top, 0) /
      bestRow.items.length;
  }

  const segments = [];

  for (const row of rows) {
    const ordered = [...row.items].sort((a, b) => a.x - b.x);
    let current = [];
    let currentRight = null;

    for (const item of ordered) {
      const gap = currentRight === null ? 0 : item.x - currentRight;
      const splitThreshold = Math.max(40, medianHeight * 4.2, item.height * 3.8);

      if (current.length && gap > splitThreshold) {
        segments.push(current);
        current = [];
      }

      current.push(item);
      currentRight = Math.max(currentRight ?? item.x, item.x + item.width);
    }

    if (current.length) segments.push(current);
  }

  return segments
    .map((segment) => {
      const ordered = [...segment].sort((a, b) => a.x - b.x);
      const x = Math.min(...ordered.map((item) => item.x));
      const top = Math.min(...ordered.map((item) => item.top));
      const right = Math.max(...ordered.map((item) => item.x + item.width));
      const bottom = Math.max(...ordered.map((item) => item.top + item.height));
      const text = normalizePdfText(ordered.map((item) => item.text).join(" "));

      return {
        text,
        x,
        top,
        right,
        bottom,
        width: right - x,
        height: bottom - top,
        centerX: (x + right) / 2,
        sourceItems: ordered
      };
    })
    .filter((line) => line.text)
    .sort((a, b) => {
      const dy = a.top - b.top;
      if (Math.abs(dy) > rowTolerance) return dy;
      return a.x - b.x;
    });
}

function extractQuestionNumber(text) {
  const clean = normalizePdfText(text);
  const namedPatterns = [
    /\bPREGUNTA\s*(?:N(?:RO|ÚMERO|UMERO|[.]?\s*°)?\.?\s*)?[:#-]?\s*(\d{1,3})\b/i,
    /\bPREGUNTA\s*N\s*[.°º]*\s*(\d{1,3})\b/i,
    /\bPREGUNTA\s*(\d{1,3})\b/i
  ];

  for (const pattern of namedPatterns) {
    const match = clean.match(pattern);
    if (match) return match[1];
  }

  const simple = clean.match(/^\s*(\d{1,3})\s*[.)-]\s+/);
  return simple ? simple[1] : null;
}

// Explicit printed headings, including split PDF glyphs. Never treat a bare
// numeric option or a calculation step as a named question heading.
function namedQuestionNumbers(items) {
  const out=[];
  for(const i of items){
    if(!/^\s*PREGUNTA\b/i.test(i.text))continue;
    let number=extractQuestionNumber(i.text);
    if(!number){
      const right=i.x+i.width;
      const next=items.filter(j=>j!==i && /^\s*\d{1,3}\s*$/.test(j.text) && j.x>=right-3 && j.x<=right+Math.max(24,i.height*2) && Math.abs(j.top-i.top)<=Math.max(4,i.height*.4)).sort((a,b)=>a.x-b.x);
      if(next.length)number=next[0].text.trim();
    }
    if(number)out.push(String(Number(number)));
  }
  if(!out.length)return groupTextItemsIntoLines(items).filter(l=>/^\s*PREGUNTA\b/i.test(l.text)).map(l=>extractQuestionNumber(l.text)).filter(Boolean).map(n=>String(Number(n)));
  return out;
}

function findQuestionStarts(lines, rawItems) {
  const starts = [];
  const seen = new Set();

  function add(line, number, source = "line") {
    if (!number) return;
    const key = `${number}:${Math.round(line.x / 5)}:${Math.round(line.top / 5)}`;
    if (seen.has(key)) return;
    seen.add(key);
    starts.push({ line, number: String(number), source });
  }

  lines.forEach((line) => add(line, extractQuestionNumber(line.text), "line"));

  for (const line of lines) {
    const clean = normalizePdfText(line.text);
    if (!/\bPREGUNTA\b/i.test(clean) || extractQuestionNumber(clean)) continue;

    const nearby = rawItems
      .filter((item) => {
        const sameBand =
          Math.abs(item.top - line.top) <= Math.max(14, line.height * 1.5);
        const closeX = item.x >= line.x - 8 && item.x <= line.right + 90;
        return sameBand && closeX;
      })
      .sort((a, b) => a.x - b.x);

    for (const item of nearby) {
      const match = normalizePdfText(item.text).match(/^\D*(\d{1,3})\D*$/);
      if (match) {
        add(line, match[1], "nearby-number");
        break;
      }
    }
  }

  return starts.sort((a, b) => {
    const dy = a.line.top - b.line.top;
    if (Math.abs(dy) > 5) return dy;
    return a.line.x - b.line.x;
  });
}

function extractAlternativeRuns(text, uppercaseOnly = false) {
  const clean = normalizePdfText(text);
  const regex = new RegExp("(?:^|\\s)\\(?([A-E])\\s*[).:-]\\s*", uppercaseOnly ? "g" : "gi");
  const matches = [];
  let match;

  while ((match = regex.exec(clean))) {
    matches.push({
      letter: match[1].toUpperCase(),
      markerStart: match.index + (match[0].startsWith(" ") ? 1 : 0),
      contentStart: regex.lastIndex
    });
  }

  return matches.map((entry, index) => {
    const next = matches[index + 1];
    const textPart = clean.slice(
      entry.contentStart,
      next ? next.markerStart : clean.length
    );

    return {
      letter: entry.letter,
      text: normalizePdfText(textPart),
      markerStart: entry.markerStart
    };
  });
}

function extractRawAlternativeMarker(text, uppercaseOnly = false) {
  const clean = normalizePdfText(text);
  const strict = clean.match(uppercaseOnly ? /^\(?([A-E])\s*[).:-]\s*$/ : /^\(?([A-E])\s*[).:-]\s*$/i);
  if (strict) return strict[1].toUpperCase();

  const attached = clean.match(uppercaseOnly ? /^\(?([A-E])\s*[).:-]\s*(?=\S)/ : /^\(?([A-E])\s*[).:-]\s*(?=\S)/i);
  return attached ? attached[1].toUpperCase() : null;
}

// Prefer a complete uppercase option series over lowercase relation premises.
function hasUppercaseOptionSeries(lines) {
  const letters = new Set(lines.flatMap(line => extractAlternativeRuns(line.text, true).map(o => o.letter)));
  const premiseLetters = new Set(lines.map(line => line.text.match(/^\s*\(?([a-e])\s*[.)]\s*(?:\s|$|(?=\S))/)?.[1]).filter(Boolean));
  return premiseLetters.size >= 2 && ['A','B','C','D'].every(letter => letters.has(letter));
}

function isStructuralMarker(text) {
  const clean = normalizePdfText(text);
  return /^(?:TEXTO|LECTURA|INFOGRAF[IÍ]A|HABILIDAD(?:ES)?|PREGUNTA|CASO|POEMA|FRAGMENTO|PASO|FIGURA)\b/i.test(clean);
}

function isHardBoundaryMarker(text) {
  const clean = normalizePdfText(text);
  return /^(?:TEXTO\s*(?:N|NRO|NÚMERO|NUMERO)?|LECTURA|INFOGRAF[IÍ]A|HABILIDAD(?:ES)?|CASO|POEMA|FRAGMENTO)\b/i.test(clean);
}


function extractAlternativesInsideCrop(rawItems, crop) {
  if (!crop || !rawItems?.length) return [];

  const left = crop.x - 3;
  const top = crop.y - 3;
  const right = crop.x + crop.width + 3;
  const bottom = crop.y + crop.height + 3;

  // IMPORTANT: alternatives are searched only inside the selected question.
  // Using the item's center avoids importing text from the neighboring column
  // when PDF.js reports an unusually wide text box.
  const insideItems = rawItems.filter((item) => {
    const centerX = item.x + item.width / 2;
    const centerY = item.top + item.height / 2;
    return (
      centerX >= left &&
      centerX <= right &&
      centerY >= top &&
      centerY <= bottom
    );
  });

  if (!insideItems.length) return [];

  const localLines = groupTextItemsIntoLines(insideItems);
  const uppercaseOnly = hasUppercaseOptionSeries(localLines);
  const alternativesByLetter = new Map();

  function register(candidate) {
    if (!candidate?.letter) return;

    const cleanText = normalizePdfText(candidate.text || '');
    const normalized = { ...candidate, text: cleanText };
    const existing = alternativesByLetter.get(normalized.letter);

    if (!existing) {
      alternativesByLetter.set(normalized.letter, normalized);
      return;
    }

    const score = (value) =>
      (value.text || '').length * 2 +
      (value.source === 'line-run' ? 8 : 0) +
      (value.source === 'raw-marker' ? 5 : 0);

    if (score(normalized) > score(existing)) {
      alternativesByLetter.set(normalized.letter, normalized);
    }
  }

  // Pass 1: reconstructed lines. This handles both vertical options and
  // horizontal layouts such as: A) 8   B) 9   C) 5.
  for (const line of localLines) {
    const runs = extractAlternativeRuns(line.text, uppercaseOnly);

    for (const run of runs) {
      register({
        letter: run.letter,
        text: run.text,
        top: line.top,
        bottom: line.bottom,
        x: line.x,
        right: line.right,
        source: 'line-run'
      });
    }
  }

  // Pass 2: raw PDF items. Some PDFs separate "A)" and "8" into different
  // objects. We rebuild the value from objects on the same visual row.
  const markers = insideItems
    .map((item) => {
      const clean = normalizePdfText(item.text);
      // If a single PDF object already contains several alternatives, the
      // line-run pass above separates them correctly. Do not let the raw
      // fallback collapse B/C/D/E into the text of A.
      if (extractAlternativeRuns(clean, uppercaseOnly).length > 1) return null;
      const match = clean.match(uppercaseOnly ? /^\(?([A-E])\s*[).:-]\s*(.*)$/ : /^\(?([A-E])\s*[).:-]\s*(.*)$/i);
      if (!match) return null;
      return {
        ...item,
        letter: match[1].toUpperCase(),
        initialText: normalizePdfText(match[2] || '')
      };
    })
    .filter(Boolean)
    .sort((a, b) => {
      const dy = a.top - b.top;
      if (Math.abs(dy) > 6) return dy;
      return a.x - b.x;
    });

  markers.forEach((marker, index) => {
    const sameRowMarkers = markers
      .filter((other) =>
        other !== marker &&
        Math.abs(other.top - marker.top) <= Math.max(7, marker.height * 0.9) &&
        other.x > marker.x
      )
      .sort((a, b) => a.x - b.x);

    const nextSameRowMarker = sameRowMarkers[0] || null;

    const rowContent = insideItems
      .filter((item) => {
        if (item === marker) return false;
        const sameRow = Math.abs(item.top - marker.top) <= Math.max(7, marker.height * 0.95);
        if (!sameRow) return false;
        if (item.x < marker.right - 2) return false;
        if (nextSameRowMarker && item.x >= nextSameRowMarker.x - 2) return false;
        return true;
      })
      .sort((a, b) => a.x - b.x)
      .map((item) => normalizePdfText(item.text))
      .filter((text) => !/^\(?[A-E]\s*[).:-]\s*$/i.test(text));

    let reconstructed = normalizePdfText(
      [marker.initialText, ...rowContent].filter(Boolean).join(' ')
    );

    // For vertically listed prose alternatives, include wrapped continuation
    // lines until the next alternative marker below.
    const nextBelow = markers
      .filter((other) => other.top > marker.top + Math.max(7, marker.height * 0.75))
      .sort((a, b) => a.top - b.top)[0];

    if (!nextSameRowMarker) {
      const continuationBottom = nextBelow ? nextBelow.top - 2 : bottom;
      const continuations = localLines
        .filter((line) =>
          line.top > marker.bottom - 1 &&
          line.top < continuationBottom &&
          line.x >= marker.x - 4 &&
          line.x <= right &&
          extractAlternativeRuns(line.text, uppercaseOnly).length === 0
        )
        .sort((a, b) => a.top - b.top)
        .map((line) => line.text);

      reconstructed = normalizePdfText(
        [reconstructed, ...continuations].filter(Boolean).join(' ')
      );
    }

    register({
      letter: marker.letter,
      text: reconstructed,
      top: marker.top,
      bottom: marker.bottom,
      x: marker.x,
      right: marker.right,
      source: 'raw-marker'
    });
  });

  // V11: recuperación quirúrgica de la alternativa A.
  // Algunos PDFs separan visualmente "A" del texto y no incluyen ")" o "."
  // en el objeto de texto. Si B/C/D/E ya fueron encontrados, buscamos un
  // objeto "A" aislado dentro del MISMO recorte y reconstruimos solamente
  // el bloque que termina justo antes de B. Así evitamos alterar la geometría
  // que ya funciona bien.
  if (
    !alternativesByLetter.has("A") &&
    ["B", "C", "D", "E"].filter((letter) =>
      alternativesByLetter.has(letter)
    ).length >= 3
  ) {
    const known = [...alternativesByLetter.values()]
      .filter((item) => item.letter !== "A")
      .sort((a, b) => {
        const dy = a.top - b.top;
        if (Math.abs(dy) > 7) return dy;
        return a.x - b.x;
      });

    const firstKnown = known[0] || null;
    const markerXs = known
      .map((item) => Number(item.x))
      .filter((value) => Number.isFinite(value));

    const anchorX = markerXs.length
      ? markerXs.sort((a, b) => a - b)[Math.floor(markerXs.length / 2)]
      : left;

    const bareACandidates = insideItems
      .filter((item) => {
        const clean = normalizePdfText(item.text);
        if (!/^\(?A\s*[).:-]?\s*$/i.test(clean)) return false;

        const nearMarkerColumn =
          Math.abs(item.x - anchorX) <= Math.max(42, crop.width * 0.12);

        const notBelowKnown =
          !firstKnown ||
          item.top <= firstKnown.top + Math.max(8, item.height);

        return nearMarkerColumn && notBelowKnown;
      })
      .sort((a, b) => {
        // Prefer the A closest to the first detected alternative.
        if (firstKnown) {
          const da = Math.abs(firstKnown.top - a.top);
          const db = Math.abs(firstKnown.top - b.top);
          if (Math.abs(da - db) > 2) return da - db;
        }
        return b.top - a.top;
      });

    const markerA = bareACandidates[0];

    if (markerA) {
      const sameRowKnown = known
        .filter((item) =>
          Math.abs(item.top - markerA.top) <= Math.max(8, markerA.height) &&
          item.x > markerA.x
        )
        .sort((a, b) => a.x - b.x);

      const nextSameRow = sameRowKnown[0] || null;

      const sameRowText = insideItems
        .filter((item) => {
          if (item === markerA) return false;

          const sameRow =
            Math.abs(item.top - markerA.top) <=
            Math.max(8, markerA.height * 1.05);

          if (!sameRow) return false;
          if (item.x < markerA.right - 2) return false;
          if (nextSameRow && item.x >= nextSameRow.x - 2) return false;

          const clean = normalizePdfText(item.text);
          return !/^\(?[A-E]\s*[).:-]?\s*$/i.test(clean);
        })
        .sort((a, b) => a.x - b.x)
        .map((item) => normalizePdfText(item.text))
        .filter(Boolean);

      let reconstructed = normalizePdfText(sameRowText.join(" "));

      // Si las alternativas son verticales, añadir las líneas envueltas
      // hasta B (o hasta la primera alternativa conocida).
      if (!nextSameRow) {
        const stopTop = firstKnown ? firstKnown.top - 2 : bottom;

        const continuation = localLines
          .filter((line) => {
            if (line.top <= markerA.bottom - 1 || line.top >= stopTop) {
              return false;
            }

            if (line.x < markerA.x - 4 || line.x > right) {
              return false;
            }

            const clean = normalizePdfText(line.text);
            if (/^\(?[B-E]\s*[).:-]?/i.test(clean)) return false;
            if (isStructuralMarker(clean)) return false;

            return true;
          })
          .sort((a, b) => a.top - b.top)
          .map((line) => {
            // Quitar un posible "A" inicial si la reconstrucción de línea
            // volvió a incorporar el marcador.
            return normalizePdfText(
              line.text.replace(/^\(?A\s*[).:-]?\s*/i, "")
            );
          })
          .filter(Boolean);

        reconstructed = normalizePdfText(
          [reconstructed, ...continuation].filter(Boolean).join(" ")
        );
      }

      if (reconstructed) {
        alternativesByLetter.set("A", {
          letter: "A",
          text: reconstructed,
          top: markerA.top,
          bottom: markerA.bottom,
          x: markerA.x,
          right: markerA.right,
          source: "recovered-bare-a"
        });
      }
    }
  }

  return [...alternativesByLetter.values()]
    .sort((a, b) => a.letter.localeCompare(b.letter))
    .map(({ letter, text }) => ({ letter, text }));
}

function buildPageDetections(lines, rawItems, canvasWidth, canvasHeight) {
  if (!lines.length || !canvasWidth || !canvasHeight || instructionOnlyPage(rawItems)) return [];

  // Separate columns BEFORE joining rows when explicit numbered headings
  // establish two independent lanes in a worked-solutions document.
  const structural = rawItems.filter(i => /^(?:PREGUNTA|RESOLUCI[ÓO]N)\s+(?:N[.°º]*\s*)?\d{1,3}\b/i.test(normalizePdfText(i.text)));
  const leftHeads = structural.filter(i => i.x < canvasWidth * .30);
  const rightHeads = structural.filter(i => i.x > canvasWidth * .49 && i.x < canvasWidth * .72);
  const independentLanes = structural.some(i => /^RESOLUCI/i.test(i.text)) && leftHeads.length > 0 && rightHeads.length > 0;
  const bareAnchors=marginAnchors(rawItems,canvasWidth,canvasHeight);
  const bareTwoLanes=bareAnchors.filter(a=>a.lane==="left").length>=2 && bareAnchors.filter(a=>a.lane==="right").length>=2;
  if (independentLanes || bareTwoLanes) {
    const left = rawItems.filter(i => i.x + i.width / 2 < canvasWidth / 2);
    const right = rawItems.filter(i => i.x + i.width / 2 >= canvasWidth / 2);
    lines = [...groupTextItemsIntoLines(left), ...groupTextItemsIntoLines(right)];
  }
  const rawQuestions = findQuestionStarts(lines, rawItems);
  if (!rawQuestions.length) return [];

  const centers = rawQuestions
    .map((item) => item.line.centerX)
    .filter((value) => Number.isFinite(value));

  // Primary detector: preserve the V9 behavior that already works well on
  // pages such as Questions 20–23.
  const hasLeft = centers.some((value) => value < canvasWidth * 0.45);
  const hasRight = centers.some((value) => value > canvasWidth * 0.55);
  let twoColumns = independentLanes || bareTwoLanes || (hasLeft && hasRight);
  let columnSplitX = canvasWidth / 2;
  let columnDetectionMode = twoColumns ? "classic" : "single";

  // V10 surgical fallback: some PDFs place the left-column headings slightly
  // closer to the centre, so the old 45/55% rule can miss an obvious two-column
  // page. Only when the classic detector fails, cluster question headings by
  // their X positions and look for one large visual gap. This leaves pages that
  // V9 already handled correctly completely unchanged.
  if (!twoColumns && centers.length >= 2) {
    const sortedCenters = [...centers].sort((a, b) => a - b);
    let largestGap = 0;
    let splitIndex = -1;

    for (let i = 0; i < sortedCenters.length - 1; i += 1) {
      const gap = sortedCenters[i + 1] - sortedCenters[i];
      if (gap > largestGap) {
        largestGap = gap;
        splitIndex = i;
      }
    }

    const minimumUsefulGap = Math.max(70, canvasWidth * 0.14);

    if (splitIndex >= 0 && largestGap >= minimumUsefulGap) {
      const leftGroup = sortedCenters.slice(0, splitIndex + 1);
      const rightGroup = sortedCenters.slice(splitIndex + 1);

      if (leftGroup.length && rightGroup.length) {
        const leftEdge = leftGroup[leftGroup.length - 1];
        const rightEdge = rightGroup[0];
        const proposedSplit = (leftEdge + rightEdge) / 2;

        // Reject pathological splits near the outer margins.
        if (
          proposedSplit > canvasWidth * 0.32 &&
          proposedSplit < canvasWidth * 0.68
        ) {
          twoColumns = true;
          columnSplitX = proposedSplit;
          columnDetectionMode = "cluster-fallback";
        }
      }
    }
  }

  // V17 surgical fallback: a page can still be two-column even when ALL
  // question headings are on just one side. This happens when the opposite
  // side contains the continuation of a question/text from the previous page.
  // The previous detectors only looked at question headings, so they treated
  // that page as a single column and allowed a right-side question to absorb
  // prose from the left side.
  //
  // This fallback only runs if V9/V10 did NOT already detect two columns.
  // Therefore pages such as Question 22, which already work correctly, keep
  // exactly the same geometry.
  if (!twoColumns && centers.length >= 1) {
    const allHeadingsRight = centers.every(
      (value) => value > canvasWidth * 0.56
    );
    const allHeadingsLeft = centers.every(
      (value) => value < canvasWidth * 0.44
    );

    if (allHeadingsRight || allHeadingsLeft) {
      const oppositeItems = rawItems.filter((item) => {
        const clean = normalizePdfText(item.text);
        if (!clean || clean.length < 2) return false;

        const centerX = item.x + item.width / 2;
        return allHeadingsRight
          ? centerX < canvasWidth * 0.46
          : centerX > canvasWidth * 0.54;
      });

      const oppositeLines = groupTextItemsIntoLines(oppositeItems)
        .filter((line) => normalizePdfText(line.text).length >= 5);

      // Require meaningful prose on the opposite side, not a page number,
      // watermark or isolated label. This keeps true single-column pages safe.
      const proseCharacterCount = oppositeLines.reduce(
        (sum, line) => sum + normalizePdfText(line.text).length,
        0
      );

      const enoughOppositeContent =
        oppositeLines.length >= 4 && proseCharacterCount >= 90;

      if (enoughOppositeContent) {
        // Look for the quietest vertical gutter near the center. If PDF text
        // boxes are wide/noisy, fall back to the exact page midpoint.
        const gutterCandidates = [
          0.46, 0.47, 0.48, 0.49, 0.50, 0.51, 0.52, 0.53, 0.54
        ].map((ratio) => {
          const x = canvasWidth * ratio;
          const band = canvasWidth * 0.018;
          const crossings = rawItems.filter((item) => {
            const itemLeft = item.x;
            const itemRight = item.x + item.width;
            return itemLeft < x + band && itemRight > x - band;
          }).length;

          return { x, crossings };
        });

        gutterCandidates.sort((a, b) => a.crossings - b.crossings);
        const bestGutter = gutterCandidates[0];

        twoColumns = true;
        columnSplitX = bestGutter?.x || canvasWidth / 2;
        columnDetectionMode = allHeadingsRight
          ? "one-sided-right-fallback"
          : "one-sided-left-fallback";
      }
    }
  }

  // V36.4: a long single-column paragraph can create false "opposite"
  // content. Only override the one-sided heuristic when actual text spans
  // cross the centre AND the page contains explicit numbered resolutions.
  // Real two-column pages and ordinary exam PDFs retain their previous path.
  const namedResolution = /^RESOLUCI[ÓO]N\s+(\d{1,3})\b/i;
  const namedQuestion = /^PREGUNTA\s*(?:N[.°º]*\s*)?\d{1,3}\b/i;
  const explicitResolution = rawItems.some(item => namedResolution.test(normalizePdfText(item.text))) ||
    lines.some(line => namedResolution.test(normalizePdfText(line.text)));
  const oppositeHeading = rawItems.some(item =>
    namedQuestion.test(normalizePdfText(item.text)) && item.x > canvasWidth * 0.48);
  const crossingSpans = rawItems.filter(item =>
    item.x < canvasWidth * 0.43 && item.x + item.width > canvasWidth * 0.54 &&
    normalizePdfText(item.text).length >= 16);
  const crossingRows = new Set(crossingSpans.map(item => Math.round(item.top / 12)));
  if (columnDetectionMode === "one-sided-left-fallback" && explicitResolution &&
      !oppositeHeading && (crossingRows.size >= 2 || crossingSpans.some(item =>
        item.x < canvasWidth * 0.2 && item.x + item.width > canvasWidth * 0.8))) {
    twoColumns = false;
    columnDetectionMode = "single-confirmed-crossing";
  }

  // V36.6: a full-width question with a central diagram can look like two lanes.
  // Require a single named question and a matching resolution on the left,
  // plus actual long lines spanning the middle within the question itself.
  if (twoColumns && !independentLanes && rawQuestions.length === 1) {
    const q = rawQuestions[0];
    const start = q.line;
    const stop = rawItems.find(i => namedResolution.test(normalizePdfText(i.text)) && i.top > start.top && i.x < canvasWidth * .30);
    const wideProse = lines.filter(l => l.top > start.top && (!stop || l.top < stop.top) && l.x < canvasWidth * .25 && l.right > canvasWidth * .78 && normalizePdfText(l.text).length >= 35);
    if (stop && start.x < canvasWidth * .25 && !oppositeHeading && wideProse.length >= 2) {
      twoColumns = false;
      columnDetectionMode = "single-confirmed-crossing";
    }
  }

  function getColumn(line) {
    if (!twoColumns) return "single";
    return (line.centerX ?? line.x) < columnSplitX ? "left" : "right";
  }

  const linesWithColumns = lines.map((line) => ({
    ...line,
    column: getColumn(line)
  }));

  const rawWithColumns = rawItems.map((item) => ({
    ...item,
    right: item.x + item.width,
    bottom: item.top + item.height,
    centerX: item.x + item.width / 2,
    column: getColumn({
      x: item.x,
      centerX: item.x + item.width / 2
    })
  }));

  const questionStarts = rawQuestions.map((item) => ({
    ...item.line,
    number: item.number,
    column: getColumn(item.line),
    boundaryType: "question"
  }));

  const hardMarkers = linesWithColumns
    .filter((line) => isHardBoundaryMarker(line.text) || namedResolution.test(normalizePdfText(line.text)))
    .filter((line) => !extractQuestionNumber(line.text))
    .map((line) => ({ ...line, boundaryType: "section" }));

  const preliminary = rawQuestions.map((question) => {
    const startLine = { ...question.line, column: getColumn(question.line) };
    const column = startLine.column;
    const minBoundaryTop =
      startLine.top + Math.max(10, startLine.height * 0.9);

    const candidateBoundaries = [
      ...questionStarts.filter(
        (marker) =>
          marker.column === column &&
          marker.top > minBoundaryTop &&
          !(
            String(marker.number) === String(question.number) &&
            Math.abs(marker.top - startLine.top) < 12
          )
      ),
      ...hardMarkers.filter(
        (marker) =>
          marker.column === column &&
          marker.top > minBoundaryTop
      )
    ].sort((a, b) => a.top - b.top);

    const nextBoundary = candidateBoundaries[0] || null;

    const regionBottom = nextBoundary
      ? (independentLanes ? nextBoundary.top - 2 : Math.max(startLine.bottom + 28, nextBoundary.top - 8))
      : canvasHeight - Math.max(18, canvasHeight * 0.018);

    const regionLines = linesWithColumns.filter(
      (line) =>
        line.column === column &&
        line.top >= startLine.top - 3 &&
        line.top < regionBottom
    );

    const regionRaw = rawWithColumns.filter(
      (item) =>
        item.column === column &&
        item.top >= startLine.top - 3 &&
        item.top < regionBottom
    );

    const uppercaseOnly = hasUppercaseOptionSeries(regionLines);
    const alternativesByLetter = new Map();

    function registerAlternative(candidate) {
      const existing = alternativesByLetter.get(candidate.letter);
      if (!existing) {
        alternativesByLetter.set(candidate.letter, candidate);
        return;
      }

      const existingScore =
        (existing.text || "").length +
        (existing.source === "line" ? 5 : 0);

      const candidateScore =
        (candidate.text || "").length +
        (candidate.source === "line" ? 5 : 0);

      if (candidateScore > existingScore) {
        alternativesByLetter.set(candidate.letter, candidate);
      }
    }

    for (const line of regionLines) {
      if (line.top <= startLine.top + 2) continue;

      const runs = extractAlternativeRuns(line.text, uppercaseOnly);
      runs.forEach((run) => {
        const fraction =
          line.text.length > 0 ? run.markerStart / line.text.length : 0;

        registerAlternative({
          letter: run.letter,
          text: run.text,
          top: line.top,
          bottom: line.bottom,
          x: line.x + line.width * fraction,
          right: line.right,
          source: "line"
        });
      });
    }

    const rawMarkers = regionRaw
      .map((item) => ({
        ...item,
        letter: extractRawAlternativeMarker(item.text, uppercaseOnly)
      }))
      .filter((item) => item.letter)
      .sort((a, b) => {
        const dy = a.top - b.top;
        if (Math.abs(dy) > 6) return dy;
        return a.x - b.x;
      });

    rawMarkers.forEach((marker, markerIndex) => {
      const nextMarker = rawMarkers[markerIndex + 1];

      const sameRowLines = regionLines
        .filter((line) => {
          const sameRow =
            Math.abs(line.top - marker.top) <=
            Math.max(8, marker.height * 0.9);

          if (!sameRow || line.right <= marker.x) return false;

          if (
            nextMarker &&
            Math.abs(nextMarker.top - marker.top) <= 8 &&
            line.x >= nextMarker.x - 2
          ) {
            return false;
          }

          return true;
        })
        .sort((a, b) => a.x - b.x);

      const reconstructed = normalizePdfText(
        sameRowLines
          .map((line) => {
            const runs = extractAlternativeRuns(line.text, uppercaseOnly);
            const own = runs.find((run) => run.letter === marker.letter);

            return own
              ? own.text
              : line.text.replace(/^\(?[A-E]\s*[).:-]\s*/i, "");
          })
          .join(" ")
      );

      registerAlternative({
        letter: marker.letter,
        text: reconstructed,
        top: marker.top,
        bottom: Math.max(
          marker.bottom,
          ...sameRowLines.map((line) => line.bottom),
          marker.bottom
        ),
        x: marker.x,
        right: Math.max(
          marker.right,
          ...sameRowLines.map((line) => line.right),
          marker.right
        ),
        source: "raw-marker"
      });
    });

    const alternatives = [...alternativesByLetter.values()].sort(
      (a, b) => a.letter.localeCompare(b.letter)
    );

    const lastAlternativeBottom = alternatives.length
      ? Math.max(...alternatives.map((item) => item.bottom))
      : null;

    const regionTextBottom = regionLines.length
      ? Math.max(...regionLines.map((line) => line.bottom))
      : startLine.bottom;

    let contentBottom;

    if (independentLanes && nextBoundary) {
      contentBottom = Math.min(regionBottom, Math.max(regionTextBottom + 3, startLine.bottom + 5));
    } else if (alternatives.length >= 4 && lastAlternativeBottom) {
      contentBottom = Math.min(
        regionBottom,
        Math.max(lastAlternativeBottom + 18, startLine.bottom + 42)
      );
    } else if (nextBoundary) {
      contentBottom = regionBottom;
    } else {
      contentBottom = Math.min(
        canvasHeight - 8,
        Math.max(
          regionTextBottom + 16,
          lastAlternativeBottom
            ? lastAlternativeBottom + 20
            : startLine.bottom + 70
        )
      );
    }

    const contentLines = regionLines.filter(
      (line) => line.top <= contentBottom + 5
    );

    let minX = Math.min(
      ...contentLines.map((line) => line.x),
      startLine.x
    );

    let maxX = Math.max(
      ...contentLines.map((line) => line.right),
      startLine.right
    );

    if (twoColumns) {
      if (column === "left") {
        minX = Math.max(
          8,
          Math.min(minX - 10, canvasWidth * 0.07)
        );

        maxX = Math.min(
          canvasWidth * 0.497,
          Math.max(maxX + 14, canvasWidth * 0.455)
        );
      } else {
        minX = Math.max(
          canvasWidth * 0.503,
          Math.min(minX - 10, canvasWidth * 0.545)
        );

        maxX = Math.min(
          canvasWidth - 8,
          Math.max(maxX + 14, canvasWidth * 0.93)
        );
      }
    } else {
      minX = Math.max(8, minX - 14);
      maxX = Math.min(canvasWidth - 8, maxX + 14);
      if (columnDetectionMode === "single-confirmed-crossing") {
        // Include drawings without text, which PDF.js cannot measure.
        minX = Math.min(minX, Math.max(8, startLine.x - 10));
        maxX = Math.max(maxX, canvasWidth * 0.96);
      }
    }

    const top = Math.max(6, startLine.top - 10);
    const bottom = Math.min(
      canvasHeight - 6,
      Math.max(contentBottom, top + (independentLanes ? 15 : 50))
    );

    const finalCrop = {
      x: minX,
      y: top,
      width: Math.max(40, maxX - minX),
      height: Math.max(independentLanes ? 15 : 50, bottom - top)
    };

    // V9: keep the proven V8 geometry, but NEVER take alternatives from
    // outside the final question rectangle. This prevents cross-column leaks.
    const strictAlternatives = extractAlternativesInsideCrop(
      rawItems,
      finalCrop
    );

    return {
      number: question.number,
      column,
      alternatives: strictAlternatives,
      crop: finalCrop,
      headline: startLine.text,
      source: question.source,
      columnDetectionMode,
      columnSplitX,
      independentLanes,
      boundedByResolution: Boolean(nextBoundary && namedResolution.test(normalizePdfText(nextBoundary.text)))
    };
  });

  const letterRank = { A: 1, B: 2, C: 3, D: 4, E: 5 };

  const maxObservedRank = Math.max(
    0,
    ...preliminary.flatMap((detection) =>
      detection.alternatives.map((alt) => letterRank[alt.letter] || 0)
    )
  );

  const expectedRank = maxObservedRank >= 4 ? maxObservedRank : 0;
  const expectedLetters = ["A", "B", "C", "D", "E"].slice(0, expectedRank);

  const finalized = preliminary.map((detection) => {
    const detectedLetters = detection.alternatives.map((alt) => alt.letter);
    const missingLetters = expectedLetters.filter(
      (letter) => !detectedLetters.includes(letter)
    );

    const altCount = detection.alternatives.length;
    let confidence = "revisar";

    if (
      expectedRank &&
      missingLetters.length === 0 &&
      altCount >= 4
    ) {
      confidence = "alta";
    } else if (altCount >= 3) {
      confidence = "media";
    }

    const grouped=groupedNumbers([{...detection,auditBox:cropBox(detection.crop,canvasWidth,canvasHeight)}],bareAnchors).length>0;
    return {
      ...detection,
      detectedLetters,
      missingLetters,
      expectedAlternativeCount: expectedRank || null,
      confidence:grouped?"revisar":confidence,
      needsReview: confidence !== "alta" || grouped
    };
  });

  return finalized.sort((a, b) => {
    const aNum = Number(a.number);
    const bNum = Number(b.number);

    if (Number.isFinite(aNum) && Number.isFinite(bNum)) {
      return aNum - bNum;
    }

    return String(a.number).localeCompare(String(b.number));
  });
}


const BACKUP_FORMAT = 'COPACABANA_EXAM_BACKUP';
const BACKUP_SCHEMA_VERSION = 1;

function sanitizeBackupFileName(value = 'examen') {
  return String(value)
    .replace(/\.pdf$/i, '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, ' ')
    .trim() || 'examen';
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };

    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function base64ToBlob(base64, type = 'application/octet-stream') {
  const binary = atob(base64 || '');
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return new Blob([bytes], { type });
}

async function serializeBlob(blob) {
  if (!(blob instanceof Blob)) return null;

  return {
    __copacabanaBlob: true,
    type: blob.type || 'application/octet-stream',
    data: await blobToBase64(blob)
  };
}

function hydrateSerializedBlob(value) {
  if (!value?.__copacabanaBlob) return value;
  return base64ToBlob(value.data, value.type);
}

async function compressBackupText(text) {
  const plainBlob = new Blob([text], {
    type: 'application/json;charset=utf-8'
  });

  if (typeof CompressionStream === 'undefined') {
    return plainBlob;
  }

  const compressedStream = plainBlob
    .stream()
    .pipeThrough(new CompressionStream('gzip'));

  return new Response(compressedStream).blob();
}

async function readBackupText(file) {
  const header = new Uint8Array(
    await file.slice(0, 2).arrayBuffer()
  );

  const isGzip = header[0] === 0x1f && header[1] === 0x8b;

  if (!isGzip) {
    return file.text();
  }

  if (typeof DecompressionStream === 'undefined') {
    throw new Error(
      'Este navegador no puede descomprimir el respaldo. Usa una versión reciente de Chrome o Edge.'
    );
  }

  const decompressedStream = file
    .stream()
    .pipeThrough(new DecompressionStream('gzip'));

  return new Response(decompressedStream).text();
}

function omitImportStorageFields(row = {}) {
  const {
    id,
    originalId,
    imageUrl,
    ...clean
  } = row;

  return clean;
}


const EXAM_CONFIG_STORAGE_PREFIX = "copacabana_exam_config_v1:";

function createDefaultExamConfig(pdfName = "") {
  return {
    title: String(pdfName || "")
      .replace(/\.pdf$/i, "")
      .replace(/[_-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim() || "Examen",
    evaluation: evaluationDraft(),
    durationMinutes: 120,
    questionOrder: "normal",
    showResults: true,
    allowBack: true,
    instructions:
      "Lee cada pregunta con atención y selecciona una sola alternativa. Revisa tus respuestas antes de finalizar.",
    updatedAt: new Date().toISOString()
  };
}

function loadLocalExamConfig(pdfName = "") {
  if (!pdfName) return createDefaultExamConfig("");

  try {
    const raw = localStorage.getItem(
      `${EXAM_CONFIG_STORAGE_PREFIX}${pdfName}`
    );

    if (!raw) return createDefaultExamConfig(pdfName);

    const parsed = JSON.parse(raw);
    const fallback = createDefaultExamConfig(pdfName);

    return {
      ...fallback,
      ...parsed,
      durationMinutes: Number.isFinite(Number(parsed?.durationMinutes))
        ? Math.max(0, Number(parsed.durationMinutes))
        : fallback.durationMinutes,
      questionOrder:
        parsed?.questionOrder === "random"
          ? "random"
          : "normal",
      showResults:
        typeof parsed?.showResults === "boolean"
          ? parsed.showResults
          : fallback.showResults,
      allowBack:
        typeof parsed?.allowBack === "boolean"
          ? parsed.allowBack
          : fallback.allowBack
    };
  } catch (error) {
    console.error(error);
    return createDefaultExamConfig(pdfName);
  }
}

function persistLocalExamConfig(pdfName, config) {
  if (!pdfName) return;

  localStorage.setItem(
    `${EXAM_CONFIG_STORAGE_PREFIX}${pdfName}`,
    JSON.stringify({
      ...config,
      updatedAt: new Date().toISOString()
    })
  );
}

function App() {
  const [professorView, setProfessorView] = useState("cropper");
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [teacherCourses, setTeacherCourses] = useState([]);
  const [teacherCoursesLoading, setTeacherCoursesLoading] = useState(false);
  const [teacherCoursesError, setTeacherCoursesError] = useState("");
  const [selectedTeacherCourse, setSelectedTeacherCourse] = useState(null);
  const [teacherResults, setTeacherResults] = useState([]);
  const [teacherResultsLoading, setTeacherResultsLoading] = useState(false);
  const [teacherResultsError, setTeacherResultsError] = useState("");
  const [teacherResultsSearch, setTeacherResultsSearch] = useState("");
  const [teacherResultsCourseFilter, setTeacherResultsCourseFilter] = useState("");
  const [teacherResultsExamFilter, setTeacherResultsExamFilter] = useState("");
  const [selectedTeacherResult, setSelectedTeacherResult] = useState(null);
  const [teacherResultDetail, setTeacherResultDetail] = useState(null);
  const [teacherResultDetailLoading, setTeacherResultDetailLoading] = useState(false);
  const [teacherResultDetailError, setTeacherResultDetailError] = useState("");

  const teacherResultCourseOptions = Array.from(
    new Map(
      teacherResults.map((item) => [
        item.idCurso,
        item.cursoNombre
      ])
    ).entries()
  );

  const teacherResultExamOptions = Array.from(
    new Map(
      teacherResults
        .filter((item) =>
          !teacherResultsCourseFilter ||
          item.idCurso === teacherResultsCourseFilter
        )
        .map((item) => [
          item.idExamen,
          item.examenTitulo
        ])
    ).entries()
  );

  const teacherResultsSearchNormalized =
    teacherResultsSearch
      .trim()
      .toLowerCase();

  const filteredTeacherResults =
    teacherResults.filter((item) => {
      const matchesCourse =
        !teacherResultsCourseFilter ||
        item.idCurso === teacherResultsCourseFilter;

      const matchesExam =
        !teacherResultsExamFilter ||
        item.idExamen === teacherResultsExamFilter;

      const searchable = [
        item.alumnoNombre,
        item.dni,
        item.examenTitulo,
        item.cursoNombre,
        item.grupoEtiqueta
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();

      const matchesSearch =
        !teacherResultsSearchNormalized ||
        searchable.includes(
          teacherResultsSearchNormalized
        );

      return (
        matchesCourse &&
        matchesExam &&
        matchesSearch
      );
    });

  const teacherResultsSummary = summarizeResults(filteredTeacherResults);

  function openTeacherCourse(course) {
    setSelectedTeacherCourse(course);
    setProfessorView("courseDetail");
  }

  function backToTeacherCourses() {
    setSelectedTeacherCourse(null);
    setProfessorView("courses");
  }

  async function openTeacherResultDetail(result) {
    const session = readPortalSession();

    if (
      !session ||
      session.role !== "teacher" ||
      !session.token
    ) {
      setTeacherResultDetailError(
        "La sesión docente no es válida."
      );
      return;
    }

    setSelectedTeacherResult(result);
    setTeacherResultDetail(null);
    setTeacherResultDetailError("");
    setTeacherResultDetailLoading(true);

    try {
      const detail =
        await platformService.getTeacherResultDetail(
          session,
          result.id
        );

      setTeacherResultDetail(detail);
    } catch (error) {
      setTeacherResultDetailError(
        error?.message ||
          "No se pudo cargar el detalle de la entrega."
      );
    } finally {
      setTeacherResultDetailLoading(false);
    }
  }

  function closeTeacherResultDetail() {
    setSelectedTeacherResult(null);
    setTeacherResultDetail(null);
    setTeacherResultDetailError("");
  }

  async function loadTeacherResults() {
    const session = readPortalSession();

    if (
      !session ||
      session.role !== "teacher" ||
      !session.token
    ) {
      setTeacherResults([]);
      setTeacherResultsError(
        "La sesión docente no es válida. Cierra sesión e ingresa nuevamente."
      );
      return;
    }

    setTeacherResultsLoading(true);
    setTeacherResultsError("");

    try {
      const data =
        await platformService.getTeacherResults(
          session
        );

      setTeacherResults(
        data.results || []
      );

    } catch (error) {
      setTeacherResults([]);
      setTeacherResultsError(
        error?.message ||
          "No se pudieron cargar los resultados."
      );
    } finally {
      setTeacherResultsLoading(false);
    }
  }

  async function loadTeacherCourses() {
    const session = readPortalSession();

    if (
      !session ||
      session.role !== "teacher" ||
      !session.token
    ) {
      setTeacherCourses([]);
      setTeacherCoursesError(
        "La sesión docente no es válida. Cierra sesión e ingresa nuevamente."
      );
      return;
    }

    setTeacherCoursesLoading(true);
    setTeacherCoursesError("");

    try {
      const rows = await platformService.getTeacherCourses(session);
      setTeacherCourses(rows);
      return rows;
    } catch (error) {
      setTeacherCourses([]);
      setTeacherCoursesError(
        error?.message ||
          "No se pudieron cargar tus cursos."
      );
      return [];
    } finally {
      setTeacherCoursesLoading(false);
    }
  }

  useEffect(() => {
    if (professorView === "courses") {
      loadTeacherCourses();
    }

    if (professorView === "results") {
      loadTeacherResults();
    }
  }, [professorView]);

  function selectExamTarget(course) {
    if (!course) {
      setExamTarget(null);
      sessionStorage.removeItem(EXAM_TARGET_KEY);
      return;
    }

    const target = {
      idAsignacion: course.idAsignacion,
      idCurso: course.idCurso,
      cursoNombre: course.cursoNombre,
      cursoArea: course.cursoArea,
      idGradoSeccion: course.idGradoSeccion,
      grupoEtiqueta: course.grupoEtiqueta,
      nivel: course.nivel,
      grado: course.grado,
      seccion: course.seccion
    };

    setExamTarget(target);
    sessionStorage.setItem(
      EXAM_TARGET_KEY,
      JSON.stringify(target)
    );
  }

  function prepareExamForCourse(course) {
    selectExamTarget(course);
    setProfessorView("cropper");
    setStudentPublishPanelOpen(false);

    window.setTimeout(() => {
      window.scrollTo({
        top: 0,
        behavior: "smooth"
      });
    }, 0);
  }

  const [pdf, setPdf] = useState(null);
  const [fileName, setFileName] = useState("");
  const [pageNumber, setPageNumber] = useState(1);
  const [status, setStatus] = useState("Selecciona un PDF para comenzar.");
  const [crop, setCrop] = useState(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [previewBlob, setPreviewBlob] = useState(null);
  const [questionNumber, setQuestionNumber] = useState("");
  const [questionContextId, setQuestionContextId] = useState("");
  // null = allow automatic suggestion; empty string = intentionally left blank.
  const [manualCorrectAnswer, setCorrectAnswer] = useState(null);
  const [solutionReport, setSolutionReport] = useState(null);
  const [visualKey, setVisualKey] = useState(null);
  const retainedKeyRef = useRef(null);
  const visualOptionsRef = useRef(null);
  const [answerKeyOpen, setAnswerKeyOpen] = useState(false);
  const [bankOpen, setBankOpen] = useState(false);
  const [answerKeyFilter, setAnswerKeyFilter] = useState("all");
  const [answerSavingId, setAnswerSavingId] = useState(null);

  // V19: respaldo portátil del examen. No usa servidor ni almacenamiento externo.
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupAction, setBackupAction] = useState('');
  const [backupProgress, setBackupProgress] = useState({
    current: 0,
    total: 0
  });
  const [importedBackupInfo, setImportedBackupInfo] = useState(null);

  // V20: configuración del examen para la futura interfaz del alumno.
  // Se guarda en localStorage y también viaja dentro del respaldo .copacabana.
  const [examConfig, setExamConfig] = useState(
    createDefaultExamConfig("")
  );
  const [examConfigSavedAt, setExamConfigSavedAt] = useState("");
  const [examConfigDirty, setExamConfigDirty] = useState(false);
  const [examConfigPanelOpen, setExamConfigPanelOpen] = useState(false);

  // V21: publicación estática para alumnos en Vercel Free.
  const [studentPublishPanelOpen, setStudentPublishPanelOpen] = useState(false);
  const [studentPublishBusy, setStudentPublishBusy] = useState(false);
  const [studentPublishProgress, setStudentPublishProgress] = useState({
    current: 0,
    total: 0,
    label: ""
  });
  const [studentPublishInfo, setStudentPublishInfo] = useState(null);
  const [examTarget, setExamTarget] = useState(() => {
    try {
      const raw = sessionStorage.getItem(EXAM_TARGET_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });

  const [isDrawing, setIsDrawing] = useState(false);
  const [savedQuestions, setSavedQuestions] = useState([]);
  const [savedContexts, setSavedContexts] = useState([]);
  const [contextTitle, setContextTitle] = useState("");
  const [contextTargetId, setContextTargetId] = useState("");
  const [saving, setSaving] = useState(false);
  const [savingContext, setSavingContext] = useState(false);
  const readingRenderedPageRef = useRef(null);
  const [interactionMode, setInteractionMode] = useState("question");
  const [pageDetections, setPageDetections] = useState([]);
  const [detectedAlternatives, setDetectedAlternatives] = useState([]);
  const [pageHasText, setPageHasText] = useState(false);
  const [pageOcrState, setPageOcrState] = useState("");
  const [visionEnabled, setVisionEnabled] = useState(true);
  const [visionFull, setVisionFull] = useState(true);
  const visionFullRef = useRef(true);
  visionFullRef.current = visionFull;
  const visionEnabledRef = useRef(true);
  const automaticSelectionRef = useRef(0);
  const teacherInteractionRef = useRef(0);
  const manuallyEditedAlternativesRef = useRef(false);
  const visiblePageRef = useRef(pageNumber);
  visiblePageRef.current = pageNumber;
  visionEnabledRef.current = visionEnabled;
  const [visualPage, setVisualPage] = useState(null);
  const [questionVisionStatus, setQuestionVisionStatus] = useState(null);
  const [visualRetry, setVisualRetry] = useState(0);
  const visualRequestRef = useRef(null);
  const [pageOcrError, setPageOcrError] = useState("");
  const [ocrRetry, setOcrRetry] = useState(0);
  const [keepContextForNext, setKeepContextForNext] = useState(false);
  const [hasSuggestedCrop, setHasSuggestedCrop] = useState(false);
  const [cropAdjusted, setCropAdjusted] = useState(false);
  const [pageTextItems, setPageTextItems] = useState([]);

  // V12: una pregunta puede tener uno o varios bloques visuales.
  // El recorte principal sigue usando exactamente la lógica anterior.
  const [continuationBlocks, setContinuationBlocks] = useState([]);
  const [addingContinuation, setAddingContinuation] = useState(false);
  const [continuationDraft, setContinuationDraft] = useState(null);

  // V13: continuación opcional de una pregunta en páginas posteriores.
  // El flujo normal y el multibloque de una misma página no cambian.
  const [crossPageMode, setCrossPageMode] = useState(false);
  const [crossPageDraft, setCrossPageDraft] = useState(null);
  const [crossPagePartCount, setCrossPagePartCount] = useState(0);

  // V15: mapa completo del examen. Solo conserva metadatos ligeros;
  // las páginas se analizan en el navegador y no se suben a ningún servidor.
  const [rawExamAnalysis, setExamAnalysis] = useState([]);
  const [discardedDetections, setDiscardedDetections] = useState([]);
  const examAnalysis = useMemo(()=>visibleDetections(rawExamAnalysis, discardedDetections),[rawExamAnalysis, discardedDetections]);
  const [examAnalysisOpen, setExamAnalysisOpen] = useState(false);
  const [examAnalysisRunning, setExamAnalysisRunning] = useState(false);
  const [examAnalysisFilter, setExamAnalysisFilter] = useState("all");
  const [examAnalysisProgress, setExamAnalysisProgress] = useState({
    current: 0,
    total: 0
  });
  const [examAnalysisMeta, setExamAnalysisMeta] = useState({
    pagesWithoutText: 0,
    pagesWithTextNoQuestions: 0,
    errors: 0
  });
  const [pendingExamJump, setPendingExamJump] = useState(null);
  const [pageDetectionsPage, setPageDetectionsPage] = useState(null);

  // V16: guardado automático de las preguntas de confianza alta que resten.
  // Todo ocurre localmente en IndexedDB; Vercel no procesa ni almacena el PDF.
  const [bulkSaveRunning, setBulkSaveRunning] = useState(false);
  const [bulkSaveProgress, setBulkSaveProgress] = useState({
    current: 0,
    total: 0,
    question: ""
  });
  const [bulkSaveFailed, setBulkSaveFailed] = useState([]);

  const canvasRef = useRef(null);
  const overlayRef = useRef(null);
  const startPointRef = useRef(null);
  const cropRef = useRef(null);
  const cropInteractionRef = useRef(null);
  const suggestedCropRef = useRef(null);
  const previewUrlRef = useRef("");
  const savedUrlsRef = useRef([]);
  const contextUrlsRef = useRef([]);
  const livePreviewLastAtRef = useRef(0);
  const livePreviewSequenceRef = useRef(0);

  const continuationBlocksRef = useRef([]);
  const continuationDraftRef = useRef(null);
  const continuationInteractionRef = useRef(null);
  const continuationDrawingRef = useRef(false);
  const addingContinuationRef = useRef(false);

  const crossPageModeRef = useRef(false);
  const crossPageOriginRef = useRef(null);
  const crossPagePartsRef = useRef([]);
  const crossPageAlternativesRef = useRef([]);
  const crossPageDraftRef = useRef(null);
  const crossPageDraftBlobRef = useRef(null);
  const crossPageInteractionRef = useRef(null);
  const crossPageDrawingRef = useRef(false);
  const crossPagePreviewSequenceRef = useRef(0);

  const examAnalysisCancelRef = useRef(false);
  const currentPdfRef = useRef(null);
  const questionWorkspaceRef = useRef(null);

  // Suggestions are derived from the current PDF, number and actual crop options.
  // No effect writes over a teacher's manual selection.
  const activeSolutionCandidates = solutionReport && solutionReport.pdf === pdf ? solutionReport.candidates : null;
  const blockedSolutionNumbers = ambiguousSolutionNumbers(examAnalysis);
  const draftBlockedNumbers = [...blockedSolutionNumbers, ...ambiguousSolutionNumbers(pageDetections)];
  const cropHeadingItems = !crossPageMode && crop && pageDetectionsPage===pageNumber ? pageTextItems.filter(i=>i.x+i.width/2>=crop.x && i.x+i.width/2<=crop.x+crop.width && i.top+i.height/2>=crop.y && i.top+i.height/2<=crop.y+crop.height) : [];
  const printedNumbers = namedQuestionNumbers(cropHeadingItems);
  const numberMismatch = printedNumbers.length>1 || (printedNumbers.length===1 && /^\d+$/.test(questionNumber) && String(Number(questionNumber))!==printedNumbers[0]);
  const uniquePageHeading = printedNumbers.length===1 && namedQuestionNumbers(pageTextItems).filter(n=>n===printedNumbers[0]).length===1 && !examAnalysis.some(i=>String(Number(i.number))===printedNumbers[0]&&i.pageNumber!==pageNumber && !(i.printedHeading===false && !i.visualBox && !(i.detectedLetters||[]).length));
  const selectedEvidence = uniquePageHeading && !numberMismatch && !crossPageMode && !addingContinuation && !continuationBlocks.length && previewBlob && activeSolutionCandidates && !savedQuestions.some(q=>String(Number(q.questionNumber))===String(Number(questionNumber))) ? selectedSolutionEvidence(activeSolutionCandidates,questionNumber,detectedAlternatives,printedNumbers,draftBlockedNumbers) : null;
  const localDecision = !numberMismatch && activeSolutionCandidates && previewBlob && interactionMode === "question" && (crossPageMode || (crop && pageDetectionsPage === pageNumber)) ? draftSolutionDecision(activeSolutionCandidates, questionNumber, detectedAlternatives, savedQuestions, draftBlockedNumbers) : null;
  const currentSolutionDecision = localDecision?.state==='ready' ? localDecision : selectedEvidence?.decision || localDecision;
  const keyContext = {pdf,report:solutionReport,page:pageNumber,number:questionNumber,selection:automaticSelectionRef.current,crop,options:detectedAlternatives,printedNumbers,edited:manuallyEditedAlternativesRef.current,blocks:continuationBlocks.length||addingContinuation||crossPageMode,valid:Boolean(previewBlob&&crop&&activeSolutionCandidates&&!numberMismatch&&pageDetectionsPage===pageNumber&&interactionMode==='question'&&(!draftBlockedNumbers.includes(String(Number(questionNumber)))||Boolean(selectedEvidence))&&!savedQuestions.some(q=>String(Number(q.questionNumber))===String(Number(questionNumber))))};
  const exactVisualKey = visionEnabled && visualKey?.pdf===pdf && visualKey?.report===solutionReport && visualKey?.blob===previewBlob && visualKey?.options===detectedAlternatives && visualKey?.number===questionNumber && visualKey?.page===pageNumber && !numberMismatch ? visualKey : null;
  const retainedKey = reusableKey(retainedKeyRef.current,keyContext);
  const usableRetainedKey = retainedKey && (visionEnabled || retainedKey.origin==='local') ? retainedKey : null;
  const currentVisualKey = exactVisualKey?.letter ? exactVisualKey : usableRetainedKey || exactVisualKey;
  const keyResolution = reconcileKeys(currentSolutionDecision,currentVisualKey);
  const suggestedAnswer = keyResolution.letter;
  const correctAnswer = manualCorrectAnswer ?? suggestedAnswer;
  useEffect(()=>{
    if(!visionEnabled||isDrawing||!crop||!previewBlob||manuallyEditedAlternativesRef.current||continuationBlocks.length||addingContinuation||crossPageMode||numberMismatch||pageDetectionsPage!==pageNumber)return;
    if(detectedAlternatives.some(o=>o.visualText))visualOptionsRef.current={pdf,page:pageNumber,number:questionNumber,selection:automaticSelectionRef.current,crop:{...crop},options:detectedAlternatives.map(o=>({...o}))};
  },[visionEnabled,isDrawing,crop,previewBlob,detectedAlternatives,questionNumber,pageNumber,pdf,numberMismatch,addingContinuation,crossPageMode,pageDetectionsPage,continuationBlocks.length]);
  useEffect(()=>{
    if(!keyContext.valid||keyContext.edited||keyContext.blocks||manualCorrectAnswer!==null||keyResolution.conflict||isDrawing)return;
    const letter=currentSolutionDecision?.state==='ready'?currentSolutionDecision.letter:exactVisualKey?.letter;
    if(letter && printedNumbers.length===1 && printedNumbers[0]===String(Number(questionNumber))){
      retainedKeyRef.current={...keyContext,crop:{...crop},options:detectedAlternatives.map(o=>({...o})),letter,origin:exactVisualKey?.letter?'gemini':detectedAlternatives.some(o=>o.visualText)?'gemini':'local'};
    }
  },[previewBlob,crop,detectedAlternatives,questionNumber,pageNumber,solutionReport,currentSolutionDecision?.state,currentSolutionDecision?.letter,exactVisualKey,manualCorrectAnswer,isDrawing,keyResolution.conflict]);
  useEffect(()=>{
    if(isDrawing || usableRetainedKey || keyResolution.conflict || !visionEnabled || !solutionReport || solutionReport.pdf!==pdf || !previewBlob || !crop || numberMismatch || manualCorrectAnswer!==null || currentSolutionDecision?.state==='ready' || saving || examAnalysisRunning || addingContinuation || crossPageMode || pageDetectionsPage!==pageNumber || interactionMode!=='question')return;
    if(questionVisionStatus?.state==='busy' && questionVisionStatus.selection===automaticSelectionRef.current)return;
    const n=String(Number(questionNumber));
    if(!/^\d{1,3}$/.test(questionNumber)||(draftBlockedNumbers.includes(n)&&!selectedEvidence)||savedQuestions.some(q=>String(Number(q.questionNumber))===n))return;
    const rows=activeSolutionCandidates.filter(c=>String(Number(c.number))===n);
    const official=selectedEvidence?.row || (rows.length===1&&!rows[0].duplicate&&!rows[0].sourceConflict?rows[0]:null);
    if(!official||!Number.isInteger(official.page))return;
    if(!['ABCD','ABCDE'].includes(detectedAlternatives.map(o=>o.letter).sort().join(''))||detectedAlternatives.some(o=>!String(o.text||'').trim()))return;
    let active=true;const selection=automaticSelectionRef.current;
    const snapshot={pdf,report:solutionReport,blob:previewBlob,options:detectedAlternatives,number:questionNumber,page:pageNumber};
    const stillCurrent=()=>active&&selection===automaticSelectionRef.current&&visionEnabledRef.current&&currentPdfRef.current===pdf;
    setVisualKey({...snapshot,busy:true});
    compareOfficialKey({pdf,solutionFile:solutionReport.source?.file,solutionPage:official.page,previewBlob,number:n,options:detectedAlternatives,official,session:readPortalSession(),pdfjs:pdfjsLib,isCurrent:stillCurrent}).then(letter=>{if(stillCurrent())setVisualKey({...snapshot,letter,busy:false});}).catch(error=>{if(stillCurrent())setVisualKey({...snapshot,busy:false,error:error.message});});
    return ()=>{active=false;};
  },[isDrawing,usableRetainedKey,keyResolution.conflict,visionEnabled,solutionReport,pdf,previewBlob,crop,questionNumber,pageNumber,detectedAlternatives,manualCorrectAnswer,currentSolutionDecision?.state,numberMismatch,saving,examAnalysisRunning,addingContinuation,crossPageMode,pageDetectionsPage,interactionMode,questionVisionStatus,savedQuestions,examAnalysis,pageDetections]);


  useEffect(() => {
    if (!fileName) {
      setExamConfig(createDefaultExamConfig(""));
      setExamConfigSavedAt("");
      setExamConfigDirty(false);
      return;
    }

    const loaded = loadLocalExamConfig(fileName);
    setExamConfig(loaded);
    setExamConfigSavedAt(loaded.updatedAt || "");
    setExamConfigDirty(false);
  }, [fileName]);

  useEffect(() => {
    return () => {
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
      savedUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      contextUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    };
  }, []);

  function replacePreview(blob) {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = "";
    }

    if (!blob) {
      setPreviewUrl("");
      setPreviewBlob(null);
      return;
    }

    const url = URL.createObjectURL(blob);
    previewUrlRef.current = url;
    setPreviewUrl(url);
    setPreviewBlob(blob);
  }

  async function refreshSaved(pdfName = fileName, advanceNumber = false) {
    if (!pdfName) {
      setSavedQuestions([]);
      return;
    }

    savedUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    savedUrlsRef.current = [];

    const rows = await getQuestionsByPdf(pdfName);
    const withUrls = rows.map((row) => {
      const imageUrl = URL.createObjectURL(row.imageBlob);
      savedUrlsRef.current.push(imageUrl);
      return { ...row, imageUrl };
    });

    setSavedQuestions(withUrls);

    const numeric = rows
      .map((row) => Number(row.questionNumber))
      .filter((value) => Number.isFinite(value));

    if (advanceNumber && numeric.length && !cropRef.current && !crossPageModeRef.current) {
      setQuestionNumber(String(Math.max(...numeric) + 1));
    }
    return withUrls;
  }

  async function refreshContexts(pdfName = fileName) {
    if (!pdfName) {
      setSavedContexts([]);
      return;
    }

    contextUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    contextUrlsRef.current = [];

    const rows = await getContextsByPdf(pdfName);
    const withUrls = rows.map((row) => {
      const pages = (row.pages || []).map((page) => {
        const imageUrl = URL.createObjectURL(page.imageBlob);
        contextUrlsRef.current.push(imageUrl);
        return { ...page, imageUrl };
      });
      return { ...row, pages };
    });

    setSavedContexts(withUrls);

    if (withUrls.length && !contextTargetId) {
      setContextTargetId(String(withUrls[0].id));
    }
  }

  function updateExamConfigField(field, value) {
    setExamConfig((current) => ({
      ...current,
      [field]: value
    }));
    setExamConfigDirty(true);
  }

  function saveExamConfiguration() {
    if (!fileName) return;

    const normalized = {
      ...examConfig,
      title:
        String(examConfig.title || "").trim() ||
        createDefaultExamConfig(fileName).title,
      durationMinutes: Math.max(
        0,
        Number(examConfig.durationMinutes) || 0
      ),
      questionOrder:
        examConfig.questionOrder === "random"
          ? "random"
          : "normal",
      showResults: Boolean(examConfig.showResults),
      allowBack: Boolean(examConfig.allowBack),
      instructions: String(examConfig.instructions || "").trim(),
      updatedAt: new Date().toISOString()
    };

    persistLocalExamConfig(fileName, normalized);
    setExamConfig(normalized);
    setExamConfigSavedAt(normalized.updatedAt);
    setExamConfigDirty(false);

    setStatus(
      `Configuración de “${normalized.title}” guardada localmente.`
    );
  }

  async function createStudentPublication({
    preview = false
  } = {}) {
    if (!fileName || !examReadyForStudents || studentPublishBusy) {
      return;
    }

    if (!examTarget?.idAsignacion) {
      setStatus(
        "Selecciona el curso y salón al que pertenece este examen antes de publicarlo."
      );
      setStudentPublishPanelOpen(true);

      if (!teacherCourses.length) {
        await loadTeacherCourses();
      }
      return;
    }

    const publishQuestions = publication.eligible;
    const publishContexts = savedContexts.filter(c=>publishQuestions.some(q=>q.contextId != null && String(q.contextId)===String(c.id)));
    if (!preview && (publication.pending || publication.excluded || configuredMissingCount || savedSequenceConflict)) {
      if (!window.confirm(`Se publicarán ${publishQuestions.length} pregunta(s) guardadas con clave. ${publication.pending} detección(es) sin guardar; ${publication.excluded} guardada(s) sin clave válida quedan fuera. ${configuredMissingCount ? `El modelo sugiere ${configuredQuestionCount} preguntas. ` : ""}¿Continuar con este examen?`)) return;
    }
    try {
      setStudentPublishBusy(true);
      setStudentPublishProgress({
        current: 0,
        total: Math.max(1, publishQuestions.length),
        label: "Preparando examen"
      });

      const studentPackage = await buildStudentPackage({
        fileName,
        examConfig,
        savedQuestions: publishQuestions,
        savedContexts: publishContexts,
        onProgress: setStudentPublishProgress
      });

      if (preview) {
        openStudentPreview(studentPackage);
        setStatus(
          `Vista previa abierta para “${studentPackage.config.title}”.`
        );
        return;
      }

      setStudentPublishProgress({
        current: Math.max(1, publishQuestions.length),
        total: Math.max(1, publishQuestions.length),
        label: "Publicando para alumnos"
      });

      const session = readPortalSession();

      const answerKey =
        publishQuestions.map((question) => ({
          key: `q-${String(
            question.id
          )}`,
          number: String(
            question.questionNumber
          ),
          answer: String(
            question.correctAnswer || ""
          ).trim().toUpperCase()
        }));

      const result = await platformService.publishTeacherExam(
        session,
        {
          assignmentId: examTarget.idAsignacion,
          studentPackage,
          answerKey
        }
      );

      setStudentPublishInfo({
        examId: result.examen?.id || "",
        title:
          result.examen?.titulo ||
          studentPackage.config.title,
        course:
          result.examen?.cursoNombre ||
          examTarget.cursoNombre,
        group:
          result.examen?.grupoEtiqueta ||
          examTarget.grupoEtiqueta,
        publishedAt:
          result.examen?.fechaPublicacion ||
          new Date().toISOString(),
        sizeBytes:
          result.examen?.tamanoBytes || 0
      });

      setStatus(
        `Examen publicado para ${examTarget.cursoNombre} · ${examTarget.grupoEtiqueta}.`
      );
    } catch (error) {
      console.error(error);
      setStatus(
        `No se pudo publicar el examen: ${
          error?.message || "error desconocido"
        }.`
      );
    } finally {
      setStudentPublishBusy(false);
      setStudentPublishProgress({
        current: 0,
        total: 0,
        label: ""
      });
    }
  }

  async function exportExamBackup() {
    if (!fileName || backupBusy) return;

    try {
      setBackupBusy(true);
      setBackupAction('export');
      setBackupProgress({ current: 0, total: 0 });

      const [questionRows, contextRows] = await Promise.all([
        getQuestionsByPdf(fileName),
        getContextsByPdf(fileName)
      ]);

      if (!questionRows.length && !contextRows.length) {
        setStatus('Todavía no hay preguntas ni lecturas guardadas para respaldar.');
        return;
      }

      const totalItems = questionRows.length + contextRows.length;
      let completed = 0;

      setBackupProgress({
        current: 0,
        total: totalItems
      });

      const serializedContexts = [];

      for (const context of contextRows) {
        const serializedPages = [];

        for (const page of context.pages || []) {
          serializedPages.push({
            ...page,
            imageBlob: await serializeBlob(page.imageBlob),
            imageUrl: undefined
          });
        }

        serializedContexts.push({
          ...context,
          originalId: context.id,
          pages: serializedPages,
          id: undefined
        });

        completed += 1;
        setBackupProgress({
          current: completed,
          total: totalItems
        });

        await new Promise((resolve) => window.setTimeout(resolve, 0));
      }

      const serializedQuestions = [];

      for (const question of questionRows) {
        serializedQuestions.push({
          ...question,
          originalId: question.id,
          imageBlob: await serializeBlob(question.imageBlob),
          imageUrl: undefined,
          id: undefined
        });

        completed += 1;
        setBackupProgress({
          current: completed,
          total: totalItems
        });

        await new Promise((resolve) => window.setTimeout(resolve, 0));
      }

      const answeredCount = questionRows.filter((question) =>
        /^[A-E]$/.test(String(question.correctAnswer || ''))
      ).length;

      const backup = {
        format: BACKUP_FORMAT,
        schemaVersion: BACKUP_SCHEMA_VERSION,
        appVersion: 'V19',
        exportedAt: new Date().toISOString(),
        pdfName: fileName,
        stats: {
          questions: questionRows.length,
          lectures: contextRows.length,
          answered: answeredCount
        },
        examConfig: {
          ...examConfig,
          updatedAt:
            examConfig.updatedAt ||
            new Date().toISOString()
        },
        questions: serializedQuestions,
        lectures: serializedContexts
      };

      setStatus('Comprimiendo respaldo local...');

      const json = JSON.stringify(backup);
      const outputBlob = await compressBackupText(json);
      const url = URL.createObjectURL(outputBlob);

      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${sanitizeBackupFileName(fileName)}.copacabana`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();

      window.setTimeout(() => URL.revokeObjectURL(url), 1500);

      const sizeMb = outputBlob.size / (1024 * 1024);

      setStatus(
        `Respaldo creado: ${questionRows.length} pregunta(s), ${contextRows.length} lectura(s) · ${sizeMb.toFixed(1)} MB.`
      );
    } catch (error) {
      console.error(error);
      setStatus(
        `No se pudo exportar el respaldo: ${error?.message || 'error desconocido'}.`
      );
    } finally {
      setBackupBusy(false);
      setBackupAction('');
      setBackupProgress({ current: 0, total: 0 });
    }
  }

  async function importExamBackup(event) {
    const file = event.target.files?.[0];
    event.target.value = '';

    if (!file || backupBusy) return;

    try {
      setBackupBusy(true);
      setBackupAction('import');
      setBackupProgress({ current: 0, total: 0 });
      setStatus('Leyendo respaldo...');

      const backupText = await readBackupText(file);
      const backup = JSON.parse(backupText);

      if (
        backup?.format !== BACKUP_FORMAT ||
        Number(backup?.schemaVersion) !== BACKUP_SCHEMA_VERSION ||
        !backup?.pdfName ||
        !Array.isArray(backup?.questions) ||
        !Array.isArray(backup?.lectures)
      ) {
        throw new Error('El archivo no es un respaldo válido de Copacabana.');
      }

      if (pdf && fileName && fileName !== backup.pdfName) {
        throw new Error(
          `Este respaldo pertenece a “${backup.pdfName}”. Carga ese PDF antes de importarlo.`
        );
      }

      // Validamos el respaldo COMPLETO antes de tocar datos existentes.
      // Así un archivo incompleto o incompatible no borra el trabajo local.
      for (const rawContext of backup.lectures) {
        for (const page of rawContext.pages || []) {
          const hydrated = hydrateSerializedBlob(page.imageBlob);
          if (!(hydrated instanceof Blob)) {
            throw new Error(
              `La lectura “${rawContext.title || 'sin nombre'}” contiene una imagen inválida.`
            );
          }
        }
      }

      for (const rawQuestion of backup.questions) {
        const hydrated = hydrateSerializedBlob(rawQuestion.imageBlob);
        if (!(hydrated instanceof Blob)) {
          throw new Error(
            `La pregunta ${rawQuestion.questionNumber || ''} contiene una imagen inválida.`
          );
        }
      }

      const [existingQuestions, existingContexts] = await Promise.all([
        getQuestionsByPdf(backup.pdfName),
        getContextsByPdf(backup.pdfName)
      ]);

      if (existingQuestions.length || existingContexts.length) {
        const replaceExisting = window.confirm(
          `Ya existen datos locales para “${backup.pdfName}”.\n\n` +
          `Preguntas actuales: ${existingQuestions.length}\n` +
          `Lecturas actuales: ${existingContexts.length}\n\n` +
          `¿Deseas reemplazarlos por este respaldo?`
        );

        if (!replaceExisting) {
          setStatus('Importación cancelada. No se modificó ningún dato.');
          return;
        }

        await clearExamByPdf(backup.pdfName);
      }

      const totalItems = backup.questions.length + backup.lectures.length;
      let completed = 0;

      setBackupProgress({
        current: 0,
        total: totalItems
      });

      const contextIdMap = new Map();
      const contextTitleMap = new Map();

      for (const rawContext of backup.lectures) {
        const oldId = rawContext.originalId;
        const pages = (rawContext.pages || []).map((page) => ({
          ...page,
          imageBlob: hydrateSerializedBlob(page.imageBlob),
          imageUrl: undefined
        }));

        const contextToSave = {
          ...omitImportStorageFields(rawContext),
          pdfName: backup.pdfName,
          pages
        };

        const newId = await saveContext(contextToSave);

        if (oldId !== undefined && oldId !== null) {
          contextIdMap.set(String(oldId), newId);
          contextTitleMap.set(String(oldId), contextToSave.title || '');
        }

        completed += 1;
        setBackupProgress({
          current: completed,
          total: totalItems
        });

        await new Promise((resolve) => window.setTimeout(resolve, 0));
      }

      for (const rawQuestion of backup.questions) {
        const oldContextId = rawQuestion.contextId;
        const mappedContextId =
          oldContextId !== undefined && oldContextId !== null
            ? contextIdMap.get(String(oldContextId)) || null
            : null;

        const questionToSave = {
          ...omitImportStorageFields(rawQuestion),
          pdfName: backup.pdfName,
          imageBlob: hydrateSerializedBlob(rawQuestion.imageBlob),
          contextId: mappedContextId,
          contextTitle: mappedContextId
            ? contextTitleMap.get(String(oldContextId)) || rawQuestion.contextTitle || ''
            : ''
        };

        if (!(questionToSave.imageBlob instanceof Blob)) {
          throw new Error(
            `La pregunta ${rawQuestion.questionNumber || ''} no contiene una imagen válida.`
          );
        }

        await saveQuestion(questionToSave);

        completed += 1;
        setBackupProgress({
          current: completed,
          total: totalItems
        });

        await new Promise((resolve) => window.setTimeout(resolve, 0));
      }

      const restoredExamConfig = {
        ...createDefaultExamConfig(backup.pdfName),
        ...(backup.examConfig || {}),
        updatedAt:
          backup.examConfig?.updatedAt ||
          new Date().toISOString()
      };

      persistLocalExamConfig(
        backup.pdfName,
        restoredExamConfig
      );

      setExamConfig(restoredExamConfig);
      setExamConfigSavedAt(restoredExamConfig.updatedAt);
      setExamConfigDirty(false);
      setFileName(backup.pdfName);

      await Promise.all([
        refreshSaved(backup.pdfName),
        refreshContexts(backup.pdfName)
      ]);

      const answered = backup.questions.filter((question) =>
        /^[A-E]$/.test(String(question.correctAnswer || ''))
      ).length;

      setImportedBackupInfo({
        pdfName: backup.pdfName,
        questions: backup.questions.length,
        lectures: backup.lectures.length,
        answered,
        importedAt: new Date().toISOString()
      });

      if (pdf) {
        setStatus(
          `Respaldo restaurado: ${backup.questions.length} pregunta(s), ${backup.lectures.length} lectura(s) y ${answered} clave(s).`
        );
      } else {
        setStatus(
          `Respaldo restaurado. Para volver a editar recortes, carga el PDF original “${backup.pdfName}”.`
        );
      }
    } catch (error) {
      console.error(error);
      const message = error?.message || 'error desconocido';

      setStatus(
        message.includes('key path') || message.includes('valid key')
          ? 'No se pudo importar: IndexedDB rechazó una clave interna. Esta versión ya limpia esos identificadores; vuelve a intentar con el mismo archivo de respaldo.'
          : `No se pudo importar el respaldo: ${message}.`
      );
    } finally {
      setBackupBusy(false);
      setBackupAction('');
      setBackupProgress({ current: 0, total: 0 });
    }
  }

  async function handlePdf(event) {
    const file = event.target.files?.[0];
    if (!file) return;

    if (file.type !== "application/pdf") {
      setStatus("Selecciona un archivo PDF válido.");
      return;
    }

    try {
      setStatus("Abriendo PDF...");
      setImportedBackupInfo(null);
      replacePreview(null);
      setCrop(null);
      cropRef.current = null;

      const buffer = await file.arrayBuffer();
      const loadedPdf = await pdfjsLib.getDocument({ data: buffer }).promise;

      setSolutionReport(null);
      currentPdfRef.current = loadedPdf;
      setPdf(loadedPdf);
      setFileName(file.name);
      setPageNumber(1);
      setQuestionNumber("");
      setQuestionContextId("");
      setCorrectAnswer(null);
      setAnswerKeyFilter("all");
      setContextTargetId("");
      setPageDetections([]);
      setPageOcrState("");
      setPageOcrError("");
      setPageDetectionsPage(null);
      setDetectedAlternatives([]);
      setInteractionMode("question");
      setExamAnalysis([]);
      setDiscardedDetections([]);
      setExamAnalysisOpen(false);
      setExamAnalysisRunning(false);
      setExamAnalysisFilter("all");
      setExamAnalysisProgress({ current: 0, total: loadedPdf.numPages });
      setExamAnalysisMeta({
        pagesWithoutText: 0,
        pagesWithTextNoQuestions: 0,
        errors: 0
      });
      setPendingExamJump(null);
      examAnalysisCancelRef.current = false;
      setKeepContextForNext(false);
      setHasSuggestedCrop(false);
      setCropAdjusted(false);
      livePreviewSequenceRef.current += 1;
      suggestedCropRef.current = null;

      crossPageModeRef.current = false;
      crossPageOriginRef.current = null;
      crossPagePartsRef.current = [];
      crossPageAlternativesRef.current = [];
      crossPageDraftRef.current = null;
      crossPageDraftBlobRef.current = null;
      crossPageInteractionRef.current = null;
      crossPageDrawingRef.current = false;
      setCrossPageMode(false);
      setCrossPageDraft(null);
      setCrossPagePartCount(0);

      await Promise.all([
        refreshSaved(file.name),
        refreshContexts(file.name)
      ]);
      setStatus(`PDF cargado: ${loadedPdf.numPages} página(s). Todo se guarda localmente en este navegador.`);
    } catch (error) {
      console.error(error);
      setStatus("No se pudo abrir el PDF.");
    }
  }

  useEffect(() => {
    if (!pdf) return;

    let cancelled = false;

    async function renderPage() {
      readingRenderedPageRef.current = null;
      setPageOcrState("");
      setPageOcrError("");
      setPageDetectionsPage(null);
      const page = await pdf.getPage(pageNumber);
      if (cancelled) return;
      const baseViewport = page.getViewport({ scale: 1 });
      const maxWidth = Math.min(window.innerWidth - 90, 980);
      const scale = Math.max(0.6, Math.min(1.7, maxWidth / baseViewport.width));
      const viewport = page.getViewport({ scale });

      const canvas = canvasRef.current;
      const context = canvas.getContext("2d");
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);

      const overlay = overlayRef.current;
      overlay.width = canvas.width;
      overlay.height = canvas.height;

      await page.render({ canvasContext: context, viewport }).promise;

      const textContent = await page.getTextContent();
      const mappedItems = textContent.items
        .filter((item) => normalizePdfText(item.str))
        .map((item) => {
          const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
          const height = Math.max(8, Math.hypot(tx[2], tx[3]));
          const width = Math.max(2, Number(item.width || 0) * scale);
          const x = tx[4];
          const top = tx[5] - height;
          return {
            text: normalizePdfText(item.str),
            x,
            top,
            width,
            height,
            right: x + width,
            bottom: top + height
          };
        });

      const lines = groupTextItemsIntoLines(mappedItems);
      const detections = buildPageDetections(
        lines,
        mappedItems,
        canvas.width,
        canvas.height
      );

      if (!cancelled) {
        setCrop(null);
        cropRef.current = null;
        manuallyEditedAlternativesRef.current=false;

        if (!crossPageModeRef.current) {
          setCorrectAnswer(null);
          replacePreview(null);
          setDetectedAlternatives([]);
        } else {
          setDetectedAlternatives(
            crossPageAlternativesRef.current || []
          );
        }

        setPageHasText(lines.length > 0);
        setPageTextItems(mappedItems);
        setPageDetections(detections);
        setPageDetectionsPage(lines.length ? pageNumber : null);
        setHasSuggestedCrop(false);
        setCropAdjusted(false);
        suggestedCropRef.current = null;
        cropInteractionRef.current = null;

        continuationBlocksRef.current = [];
        continuationDraftRef.current = null;
        continuationInteractionRef.current = null;
        continuationDrawingRef.current = false;
        addingContinuationRef.current = false;
        setContinuationBlocks([]);
        setContinuationDraft(null);
        setAddingContinuation(false);

        crossPageDraftRef.current = null;
        crossPageDraftBlobRef.current = null;
        crossPageInteractionRef.current = null;
        crossPageDrawingRef.current = false;
        setCrossPageDraft(null);

        redrawOverlay(null);
        readingRenderedPageRef.current = { pdf, pageNumber };

        if (!lines.length) {
          if (crossPageModeRef.current) setStatus(`Continuación de la pregunta ${questionNumber || ""}: selecciona únicamente la parte que continúa en la página ${pageNumber}.`);
          setPageOcrState("busy");
          // No se vuelve a dibujar ni se borra un recorte manual al terminar OCR.
          try {
            const recognized = await getOcrPageItems(pdf, pageNumber);
            if (cancelled) return;
            const items = scaleOcrItems(recognized, scale);
            const ocrLines = groupTextItemsIntoLines(items);
            const suggestions = markOcrReview(buildPageDetections(ocrLines, items, canvas.width, canvas.height));
            setPageHasText(ocrLines.length > 0);
            setPageTextItems(items);
            setPageDetections(suggestions);
            setPageOcrState("done");
          } catch (error) {
            if (cancelled) return;
            setPageOcrState("error");
            setPageOcrError(error?.message || "No se pudo reconocer la página.");
          }
          if (!cancelled) setPageDetectionsPage(pageNumber);
          return;
        }

        if (crossPageModeRef.current) {
          setStatus(
            `Continuación de la pregunta ${questionNumber || ""}: selecciona únicamente la parte que continúa en la página ${pageNumber}.`
          );
          return;
        }

        if (detections.length) {
          setStatus(
            `${detections.length} pregunta(s) detectada(s) automáticamente en la página ${pageNumber}.`
          );
        } else if (lines.length) {
          setStatus(
            `No encontré encabezados de pregunta en la página ${pageNumber}. Puede ser una lectura.`
          );
        } else {
          setStatus(
            `Esta página no contiene texto seleccionable.`
          );
        }
      }
    }

    renderPage();
    return () => { cancelled = true; };
  }, [pdf, pageNumber, ocrRetry]);

  // Visual review is opt-in once per teacher workspace. It never modifies an
  // existing manual crop, local detection or stored image.
  useEffect(() => {
    if (!visionEnabled || !pdf || pageDetectionsPage !== pageNumber || pageOcrState === "busy" || examAnalysisRunning || crossPageMode || instructionOnlyPage(pageTextItems)) return;
    const forced = visualRequestRef.current?.pdf === pdf && visualRequestRef.current?.page === pageNumber && visualRequestRef.current?.retry === visualRetry;
    const needs = visionFull || pageOcrState === "done" || pageOcrState === "error" || !pageDetections.length || pageDetections.some(d => d.needsReview || d.missingLetters?.length || !["ABCD","ABCDE"].includes((d.detectedLetters||d.alternatives?.map(a=>a.letter)||[]).slice().sort().join("")));
    if (!needs && !forced) return;
    let active = true;
    setVisualPage({pdf,page:pageNumber,busy:true,questions:[],error:""});
    getVisionPage(pdf,pageNumber,readPortalSession()).then(result=>{
      if(active)setVisualPage({pdf,page:pageNumber,busy:false,questions:result.questions,usage:result.usage,cacheHit:result.cacheHit,error:""});
    }).catch(error=>{
      if(active)setVisualPage({pdf,page:pageNumber,busy:false,questions:[],error:error.message||"No disponible"});
    });
    return ()=>{active=false;};
  }, [visionEnabled,visionFull,pdf,pageNumber,pageDetectionsPage,pageOcrState,pageDetections,examAnalysisRunning,crossPageMode,visualRetry]);

  useEffect(() => {
    if (!pendingExamJump || saving) return;
    if (pageNumber !== pendingExamJump.pageNumber) return;
    if (pageDetectionsPage !== pendingExamJump.pageNumber) return;

    const item=pendingExamJump;
    const matches=pageDetections.filter(d=>String(d.number)===String(item.number));
    if (addingContinuationRef.current || crossPageModeRef.current) {setPendingExamJump(null);return;}
    setPendingExamJump(null);
    if(visionEnabled && item.auditRecovered && item.visualBox){const d=visualDetection({number:item.number,box:item.visualBox,options:item.alternatives});if(d){applyDetectedQuestion(d,true);return;}}
    if(matches.length===1){applyDetectedQuestion(matches[0],false,item.forceVision);return;}
    if(visionEnabled && matches.length===0){
      const visual=visualPage?.pdf===pdf && visualPage?.page===pageNumber ? visualPage.questions?.find(q=>String(q.number)===String(item.number)) : null;
      const q=visual || (item.visualBox ? {number:item.number,box:item.visualBox,options:item.alternatives} : null);
      if(q){applyDetectedQuestion(visualDetection(q),true);return;}
    }
    setStatus(`Abrí la página ${item.pageNumber}, pero esa pregunta necesita revisión manual.`);
  }, [pendingExamJump, pageNumber, pageDetectionsPage, pageDetections, saving]);


  function mergeAlternativesFromCrops(
    primaryRectangle,
    blocks = continuationBlocksRef.current,
    draftRectangle = null
  ) {
    if (interactionMode !== "question" || !primaryRectangle) return [];

    const rectangles = [
      primaryRectangle,
      ...(blocks || []).map((block) => block.crop),
      ...(draftRectangle ? [draftRectangle] : [])
    ].filter(Boolean);

    const byLetter = new Map();

    rectangles.forEach((rectangle) => {
      extractAlternativesInsideCrop(pageTextItems, rectangle).forEach((alt) => {
        // El primer valor fiable gana. Un bloque de continuación solo completa
        // letras que faltaban en el bloque principal.
        if (!byLetter.has(alt.letter)) {
          byLetter.set(alt.letter, alt);
        }
      });
    });

    return [...byLetter.values()].sort((a, b) =>
      a.letter.localeCompare(b.letter)
    );
  }

  function refreshAlternativesForCrop(rectangle) {
    if (interactionMode !== "question" || !rectangle) return [];
    const native = mergeAlternativesFromCrops(rectangle);
    const inside=pageTextItems.filter(i=>i.x+i.width/2>=rectangle.x&&i.x+i.width/2<=rectangle.x+rectangle.width&&i.top+i.height/2>=rectangle.y&&i.top+i.height/2<=rectangle.y+rectangle.height);
    const headings=namedQuestionNumbers(inside);
    const alternatives=visionEnabled?enrichCropOptions(visualOptionsRef.current,{pdf,page:pageNumber,number:questionNumber,selection:automaticSelectionRef.current,crop:rectangle,options:native,printedNumbers:headings,edited:manuallyEditedAlternativesRef.current,blocks:continuationBlocksRef.current.length}):native;
    setDetectedAlternatives(alternatives);
    return alternatives;
  }


  function getPointerPosition(event) {
    const canvas = overlayRef.current;
    const rect = canvas.getBoundingClientRect();
    const touch =
      event.touches?.[0] ||
      event.changedTouches?.[0];

    const clientX = touch ? touch.clientX : event.clientX;
    const clientY = touch ? touch.clientY : event.clientY;

    return {
      x:
        (clientX - rect.left) *
        (canvas.width / rect.width),
      y:
        (clientY - rect.top) *
        (canvas.height / rect.height)
    };
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function getCropHandles(rectangle) {
    if (!rectangle) return [];

    const left = rectangle.x;
    const top = rectangle.y;
    const right = rectangle.x + rectangle.width;
    const bottom = rectangle.y + rectangle.height;
    const midX = left + rectangle.width / 2;
    const midY = top + rectangle.height / 2;

    return [
      { id: "nw", x: left, y: top, cursor: "nwse-resize" },
      { id: "n", x: midX, y: top, cursor: "ns-resize" },
      { id: "ne", x: right, y: top, cursor: "nesw-resize" },
      { id: "e", x: right, y: midY, cursor: "ew-resize" },
      { id: "se", x: right, y: bottom, cursor: "nwse-resize" },
      { id: "s", x: midX, y: bottom, cursor: "ns-resize" },
      { id: "sw", x: left, y: bottom, cursor: "nesw-resize" },
      { id: "w", x: left, y: midY, cursor: "ew-resize" }
    ];
  }

  function hitTestCrop(point) {
    const rectangle = cropRef.current;
    if (!rectangle) return { type: "draw", cursor: "crosshair" };

    const overlay = overlayRef.current;
    const displayRect = overlay.getBoundingClientRect();
    const visualScale =
      displayRect.width > 0
        ? overlay.width / displayRect.width
        : 1;

    const hitRadius = 13 * visualScale;

    for (const handle of getCropHandles(rectangle)) {
      if (
        Math.abs(point.x - handle.x) <= hitRadius &&
        Math.abs(point.y - handle.y) <= hitRadius
      ) {
        return {
          type: "resize",
          handle: handle.id,
          cursor: handle.cursor
        };
      }
    }

    const inside =
      point.x >= rectangle.x &&
      point.x <= rectangle.x + rectangle.width &&
      point.y >= rectangle.y &&
      point.y <= rectangle.y + rectangle.height;

    if (inside) return { type: "move", cursor: "move" };

    return { type: "draw", cursor: "crosshair" };
  }

  function hitTestContinuation(point) {
    const rectangle = continuationDraftRef.current;
    if (!rectangle) return { type: "draw", cursor: "crosshair" };

    const overlay = overlayRef.current;
    const displayRect = overlay.getBoundingClientRect();
    const visualScale =
      displayRect.width > 0
        ? overlay.width / displayRect.width
        : 1;

    const hitRadius = 13 * visualScale;

    for (const handle of getCropHandles(rectangle)) {
      if (
        Math.abs(point.x - handle.x) <= hitRadius &&
        Math.abs(point.y - handle.y) <= hitRadius
      ) {
        return {
          type: "resize",
          handle: handle.id,
          cursor: handle.cursor
        };
      }
    }

    const inside =
      point.x >= rectangle.x &&
      point.x <= rectangle.x + rectangle.width &&
      point.y >= rectangle.y &&
      point.y <= rectangle.y + rectangle.height;

    if (inside) return { type: "move", cursor: "move" };
    return { type: "draw", cursor: "crosshair" };
  }

  function setOverlayCursor(point) {
    const overlay = overlayRef.current;
    if (!overlay) return;

    const hit = hitTestCrop(point);
    overlay.style.cursor = hit.cursor || "crosshair";
  }

  function beginCrop(event) {
    if (!pdf) return;
    event.preventDefault();

    const point = getPointerPosition(event);
    const currentCrop = cropRef.current;
    const hit = hitTestCrop(point);

    startPointRef.current = point;
    setIsDrawing(true);

    if (
      currentCrop &&
      (hit.type === "move" || hit.type === "resize")
    ) {
      cropInteractionRef.current = {
        type: hit.type,
        handle: hit.handle || null,
        startPoint: point,
        startCrop: { ...currentCrop }
      };
      return;
    }

    const initial = {
      x: point.x,
      y: point.y,
      width: 0,
      height: 0
    };

    cropInteractionRef.current = {
      type: "draw",
      startPoint: point,
      startCrop: initial
    };

    suggestedCropRef.current = null;
    setHasSuggestedCrop(false);
    setCropAdjusted(false);

    // Un nuevo recorte principal inicia una pregunta nueva.
    retainedKeyRef.current=null;
    ++automaticSelectionRef.current;
    setCorrectAnswer(null);
    continuationBlocksRef.current = [];
    continuationDraftRef.current = null;
    addingContinuationRef.current = false;
    setContinuationBlocks([]);
    setContinuationDraft(null);
    setAddingContinuation(false);

    cropRef.current = initial;
    setCrop(initial);
    setDetectedAlternatives([]);
    replacePreview(null);
    redrawOverlay(initial);
  }

  function resizeCropFromHandle(startCrop, handle, dx, dy) {
    const overlay = overlayRef.current;
    const minSize = 28;

    let left = startCrop.x;
    let top = startCrop.y;
    let right = startCrop.x + startCrop.width;
    let bottom = startCrop.y + startCrop.height;

    if (handle.includes("w")) left += dx;
    if (handle.includes("e")) right += dx;
    if (handle.includes("n")) top += dy;
    if (handle.includes("s")) bottom += dy;

    if (right - left < minSize) {
      if (handle.includes("w")) left = right - minSize;
      else right = left + minSize;
    }

    if (bottom - top < minSize) {
      if (handle.includes("n")) top = bottom - minSize;
      else bottom = top + minSize;
    }

    left = clamp(left, 0, overlay.width - minSize);
    top = clamp(top, 0, overlay.height - minSize);
    right = clamp(right, left + minSize, overlay.width);
    bottom = clamp(bottom, top + minSize, overlay.height);

    return {
      x: left,
      y: top,
      width: right - left,
      height: bottom - top
    };
  }

  function moveCrop(event) {
    const point = getPointerPosition(event);

    if (!isDrawing || !cropInteractionRef.current) {
      setOverlayCursor(point);
      return;
    }

    event.preventDefault();

    const interaction = cropInteractionRef.current;
    const start = interaction.startPoint;
    const dx = point.x - start.x;
    const dy = point.y - start.y;
    let nextCrop;

    if (interaction.type === "draw") {
      nextCrop = {
        x: Math.min(start.x, point.x),
        y: Math.min(start.y, point.y),
        width: Math.abs(point.x - start.x),
        height: Math.abs(point.y - start.y)
      };
    } else if (interaction.type === "move") {
      const overlay = overlayRef.current;
      const original = interaction.startCrop;

      nextCrop = {
        ...original,
        x: clamp(
          original.x + dx,
          0,
          overlay.width - original.width
        ),
        y: clamp(
          original.y + dy,
          0,
          overlay.height - original.height
        )
      };
    } else {
      nextCrop = resizeCropFromHandle(
        interaction.startCrop,
        interaction.handle,
        dx,
        dy
      );
    }

    cropRef.current = nextCrop;
    setCrop(nextCrop);

    if (interaction.type !== "draw") {
      setCropAdjusted(true);
    }

    redrawOverlay(nextCrop);
    showLivePreview(nextCrop);
    setOverlayCursor(point);
  }

  async function endCrop(event) {
    if (!isDrawing) return;

    event.preventDefault();
    setIsDrawing(false);

    const interaction = cropInteractionRef.current;
    cropInteractionRef.current = null;

    const currentCrop = cropRef.current;

    if (
      !currentCrop ||
      currentCrop.width < 10 ||
      currentCrop.height < 10
    ) {
      setCrop(null);
      cropRef.current = null;
      redrawOverlay(null);
      setStatus(
        "El recorte fue demasiado pequeño. Inténtalo nuevamente."
      );
      return;
    }

    const localAlternatives =
      await finalizeLivePreview(currentCrop) ||
      refreshAlternativesForCrop(currentCrop);

    const altMessage = interactionMode === "question"
      ? ` · ${localAlternatives.length} alternativa(s) dentro del recorte`
      : "";

    if (
      interaction?.type === "move" ||
      interaction?.type === "resize"
    ) {
      setStatus(
        `Recorte ajustado${altMessage}. La vista previa se actualizó automáticamente.`
      );
    } else {
      setStatus(
        `Área seleccionada${altMessage}. La vista previa ya está actualizada; puedes moverla o redimensionarla desde las barritas doradas.`
      );
    }
  }

  function drawHandle(ctx, handle, visualScale) {
    const isMiddle = ["n", "e", "s", "w"].includes(handle.id);
    const longSide = 22 * visualScale;
    const shortSide = 7 * visualScale;
    const cornerSize = 10 * visualScale;

    let width = cornerSize;
    let height = cornerSize;

    if (isMiddle) {
      if (handle.id === "n" || handle.id === "s") {
        width = longSide;
        height = shortSide;
      } else {
        width = shortSide;
        height = longSide;
      }
    }

    ctx.save();
    ctx.setLineDash([]);
    ctx.fillStyle = "#f2b91f";
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = Math.max(1.2, 1.5 * visualScale);

    ctx.beginPath();

    if (typeof ctx.roundRect === "function") {
      ctx.roundRect(
        handle.x - width / 2,
        handle.y - height / 2,
        width,
        height,
        Math.min(4 * visualScale, shortSide / 2)
      );
    } else {
      ctx.rect(
        handle.x - width / 2,
        handle.y - height / 2,
        width,
        height
      );
    }

    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  function redrawOverlay(rectangle) {
    const overlay = overlayRef.current;
    if (!overlay) return;

    const ctx = overlay.getContext("2d");
    ctx.clearRect(0, 0, overlay.width, overlay.height);

    if (!rectangle) {
      overlay.style.cursor = "crosshair";
      return;
    }

    const displayRect = overlay.getBoundingClientRect();
    const visualScale =
      displayRect.width > 0
        ? overlay.width / displayRect.width
        : 1;

    const confirmedExtras = continuationBlocksRef.current || [];
    const draft = continuationDraftRef.current;

    ctx.save();
    ctx.fillStyle = addingContinuationRef.current
      ? "rgba(7, 20, 38, 0.18)"
      : "rgba(7, 20, 38, 0.32)";
    ctx.fillRect(0, 0, overlay.width, overlay.height);

    // Mantener visibles todos los bloques que forman la misma pregunta.
    [rectangle, ...confirmedExtras.map((block) => block.crop), draft]
      .filter(Boolean)
      .forEach((rect) => {
        ctx.clearRect(rect.x, rect.y, rect.width, rect.height);
      });

    // Recorte principal: exactamente el mismo color y estilo que ya funcionaba.
    ctx.strokeStyle = "#e3ad21";
    ctx.lineWidth = Math.max(2, 2.5 * visualScale);
    ctx.setLineDash([8 * visualScale, 6 * visualScale]);
    ctx.strokeRect(
      rectangle.x,
      rectangle.y,
      rectangle.width,
      rectangle.height
    );

    // Bloques confirmados: azul discreto para no confundirlos con el principal.
    confirmedExtras.forEach((block) => {
      ctx.strokeStyle = "#2d7fbd";
      ctx.setLineDash([6 * visualScale, 5 * visualScale]);
      ctx.strokeRect(
        block.crop.x,
        block.crop.y,
        block.crop.width,
        block.crop.height
      );
    });

    // Bloque que se está preparando.
    if (draft) {
      ctx.strokeStyle = "#1aa6a3";
      ctx.setLineDash([7 * visualScale, 5 * visualScale]);
      ctx.strokeRect(draft.x, draft.y, draft.width, draft.height);
    }

    ctx.restore();

    if (addingContinuationRef.current && draft) {
      getCropHandles(draft).forEach((handle) =>
        drawHandle(ctx, handle, visualScale)
      );
    } else {
      getCropHandles(rectangle).forEach((handle) =>
        drawHandle(ctx, handle, visualScale)
      );
    }
  }

  async function resetSuggestedCrop() {
    if (!suggestedCropRef.current) return;

    const rectangle = {
      ...suggestedCropRef.current
    };

    cropRef.current = rectangle;
    setCrop(rectangle);
    setCropAdjusted(false);
    refreshAlternativesForCrop(rectangle);
    replacePreview(null);
    redrawOverlay(rectangle);

    try {
      const blob = continuationBlocksRef.current.length > 0
        ? await createCombinedCropBlob(
            rectangle,
            continuationBlocksRef.current
          )
        : await createCropBlob(rectangle);
      if (blob) replacePreview(blob);
    } catch (error) {
      console.error(error);
    }

    setStatus(
      "Se restauró el recorte automático sugerido."
    );
  }

  function canvasToBlob(canvas, type = "image/png", quality = 1) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (!blob) reject(new Error("No se pudo generar la imagen."));
        else resolve(blob);
      }, type, quality);
    });
  }

  async function renderPdfPageToBlob(targetPageNumber) {
    const page = await pdf.getPage(targetPageNumber);
    const viewport = page.getViewport({ scale: 1.6 });
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);

    await page.render({
      canvasContext: canvas.getContext("2d"),
      viewport
    }).promise;

    return canvasToBlob(canvas, "image/webp", 0.92);
  }

  function createCropCanvas(rectangle = cropRef.current) {
    if (!rectangle || !canvasRef.current) return null;

    const source = canvasRef.current;
    const output = document.createElement("canvas");

    const x = Math.max(0, Math.floor(rectangle.x));
    const y = Math.max(0, Math.floor(rectangle.y));
    const width = Math.min(
      source.width - x,
      Math.max(1, Math.floor(rectangle.width))
    );
    const height = Math.min(
      source.height - y,
      Math.max(1, Math.floor(rectangle.height))
    );

    if (width <= 1 || height <= 1) return null;

    output.width = width;
    output.height = height;

    const ctx = output.getContext("2d");
    ctx.drawImage(
      source,
      x,
      y,
      width,
      height,
      0,
      0,
      width,
      height
    );

    return output;
  }

  async function createCropBlob(rectangle = cropRef.current) {
    const output = createCropCanvas(rectangle);
    if (!output) return null;
    return canvasToBlob(output, "image/png", 1);
  }

  function createCombinedCropCanvas(
    primaryRectangle = cropRef.current,
    blocks = continuationBlocksRef.current,
    draftRectangle = null
  ) {
    if (!primaryRectangle) return null;

    const rectangles = [
      primaryRectangle,
      ...(blocks || []).map((block) => block.crop),
      ...(draftRectangle ? [draftRectangle] : [])
    ].filter(Boolean);

    // Importante: una pregunta normal sigue generándose exactamente igual.
    if (rectangles.length === 1) {
      return createCropCanvas(primaryRectangle);
    }

    const pieces = rectangles
      .map((rectangle) => createCropCanvas(rectangle))
      .filter(Boolean);

    if (!pieces.length) return null;

    const padding = 12;
    const gap = 12;
    const width = Math.max(...pieces.map((piece) => piece.width)) + padding * 2;
    const height =
      pieces.reduce((sum, piece) => sum + piece.height, 0) +
      gap * (pieces.length - 1) +
      padding * 2;

    const output = document.createElement("canvas");
    output.width = width;
    output.height = height;

    const ctx = output.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);

    let y = padding;
    pieces.forEach((piece) => {
      ctx.drawImage(piece, padding, y);
      y += piece.height + gap;
    });

    return output;
  }

  async function createCombinedCropBlob(
    primaryRectangle = cropRef.current,
    blocks = continuationBlocksRef.current,
    draftRectangle = null
  ) {
    const output = createCombinedCropCanvas(
      primaryRectangle,
      blocks,
      draftRectangle
    );
    if (!output) return null;
    return canvasToBlob(output, "image/png", 1);
  }

  async function combineImageBlobsVertically(blobs) {
    const validBlobs = (blobs || []).filter(Boolean);
    if (!validBlobs.length) return null;
    if (validBlobs.length === 1) return validBlobs[0];

    const bitmaps = await Promise.all(
      validBlobs.map((blob) => createImageBitmap(blob))
    );

    try {
      const padding = 12;
      const gap = 12;
      const width =
        Math.max(...bitmaps.map((bitmap) => bitmap.width)) +
        padding * 2;
      const height =
        bitmaps.reduce((sum, bitmap) => sum + bitmap.height, 0) +
        gap * (bitmaps.length - 1) +
        padding * 2;

      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;

      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);

      let y = padding;
      bitmaps.forEach((bitmap) => {
        ctx.drawImage(bitmap, padding, y);
        y += bitmap.height + gap;
      });

      return await canvasToBlob(canvas, "image/png", 1);
    } finally {
      bitmaps.forEach((bitmap) => bitmap.close?.());
    }
  }

  function mergeAlternativeLists(...lists) {
    const byLetter = new Map();

    lists.flat().filter(Boolean).forEach((alternative) => {
      if (!alternative?.letter) return;
      if (!byLetter.has(alternative.letter)) {
        byLetter.set(alternative.letter, alternative);
      }
    });

    return [...byLetter.values()].sort((a, b) =>
      a.letter.localeCompare(b.letter)
    );
  }

  function showLivePreview(rectangle) {
    if (!rectangle || rectangle.width < 10 || rectangle.height < 10) return;

    const now = performance.now();

    // Aproximadamente 15-18 actualizaciones por segundo: suficientemente
    // fluido para mover las barritas sin castigar demasiado al navegador.
    if (now - livePreviewLastAtRef.current < 60) return;
    livePreviewLastAtRef.current = now;

    const output =
      continuationBlocksRef.current.length > 0
        ? createCombinedCropCanvas(
            rectangle,
            continuationBlocksRef.current
          )
        : createCropCanvas(rectangle);
    if (!output) return;

    // Si había un ObjectURL final, se libera antes de mostrar el frame vivo.
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = "";
    }

    // JPEG ligero para la vista dinámica. El guardado final sigue siendo PNG.
    setPreviewUrl(output.toDataURL("image/jpeg", 0.82));
    setPreviewBlob(null);

    if (interactionMode === "question") {
      refreshAlternativesForCrop(rectangle);
    }
  }

  async function finalizeLivePreview(rectangle) {
    if (!rectangle || rectangle.width < 10 || rectangle.height < 10) return;

    const sequence = ++livePreviewSequenceRef.current;

    const alternatives =
      interactionMode === "question"
        ? refreshAlternativesForCrop(rectangle)
        : [];

    const blob =
      continuationBlocksRef.current.length > 0
        ? await createCombinedCropBlob(
            rectangle,
            continuationBlocksRef.current
          )
        : await createCropBlob(rectangle);

    // Evita que una conversión antigua reemplace a una selección más reciente.
    if (sequence !== livePreviewSequenceRef.current || !blob) return;

    replacePreview(blob);
    return alternatives;
  }

  function redrawCrossPageOverlay(rectangle) {
    const overlay = overlayRef.current;
    if (!overlay) return;

    const ctx = overlay.getContext("2d");
    ctx.clearRect(0, 0, overlay.width, overlay.height);

    if (!rectangle) {
      overlay.style.cursor = "crosshair";
      return;
    }

    const displayRect = overlay.getBoundingClientRect();
    const visualScale =
      displayRect.width > 0
        ? overlay.width / displayRect.width
        : 1;

    ctx.save();
    ctx.fillStyle = "rgba(7, 20, 38, 0.24)";
    ctx.fillRect(0, 0, overlay.width, overlay.height);

    ctx.clearRect(
      rectangle.x,
      rectangle.y,
      rectangle.width,
      rectangle.height
    );

    ctx.strokeStyle = "#2d7fbd";
    ctx.lineWidth = Math.max(2, 2.5 * visualScale);
    ctx.setLineDash([8 * visualScale, 6 * visualScale]);
    ctx.strokeRect(
      rectangle.x,
      rectangle.y,
      rectangle.width,
      rectangle.height
    );
    ctx.restore();

    getCropHandles(rectangle).forEach((handle) =>
      drawHandle(ctx, handle, visualScale)
    );
  }

  function hitTestCrossPage(point) {
    const rectangle = crossPageDraftRef.current;
    if (!rectangle) return { type: "draw", cursor: "crosshair" };

    const overlay = overlayRef.current;
    const displayRect = overlay.getBoundingClientRect();
    const visualScale =
      displayRect.width > 0
        ? overlay.width / displayRect.width
        : 1;

    const hitRadius = 13 * visualScale;

    for (const handle of getCropHandles(rectangle)) {
      if (
        Math.abs(point.x - handle.x) <= hitRadius &&
        Math.abs(point.y - handle.y) <= hitRadius
      ) {
        return {
          type: "resize",
          handle: handle.id,
          cursor: handle.cursor
        };
      }
    }

    const inside =
      point.x >= rectangle.x &&
      point.x <= rectangle.x + rectangle.width &&
      point.y >= rectangle.y &&
      point.y <= rectangle.y + rectangle.height;

    if (inside) return { type: "move", cursor: "move" };
    return { type: "draw", cursor: "crosshair" };
  }

  function beginCrossPageCrop(event) {
    if (!pdf || !crossPageModeRef.current) return;
    event.preventDefault();

    const point = getPointerPosition(event);
    const current = crossPageDraftRef.current;
    const hit = hitTestCrossPage(point);

    crossPageDrawingRef.current = true;

    if (current && (hit.type === "move" || hit.type === "resize")) {
      crossPageInteractionRef.current = {
        type: hit.type,
        handle: hit.handle || null,
        startPoint: point,
        startCrop: { ...current }
      };
      return;
    }

    const initial = {
      x: point.x,
      y: point.y,
      width: 0,
      height: 0
    };

    crossPageInteractionRef.current = {
      type: "draw",
      startPoint: point,
      startCrop: initial
    };

    crossPageDraftRef.current = initial;
    setCrossPageDraft(initial);
    redrawCrossPageOverlay(initial);
  }

  async function updateCrossPagePreview(rectangle, final = false) {
    if (!rectangle || rectangle.width < 10 || rectangle.height < 10) {
      return;
    }

    const sequence = ++crossPagePreviewSequenceRef.current;
    const currentBlob = await createCropBlob(rectangle);
    if (!currentBlob) return;

    const combinedBlob = await combineImageBlobsVertically([
      ...crossPagePartsRef.current.map((part) => part.imageBlob),
      currentBlob
    ]);

    if (
      sequence !== crossPagePreviewSequenceRef.current ||
      !combinedBlob
    ) {
      return;
    }

    replacePreview(combinedBlob);

    const currentAlternatives = extractAlternativesInsideCrop(
      pageTextItems,
      rectangle
    );

    setDetectedAlternatives(
      mergeAlternativeLists(
        crossPageAlternativesRef.current,
        currentAlternatives
      )
    );

    if (final) {
      crossPageDraftBlobRef.current = currentBlob;
    }
  }

  function moveCrossPageCrop(event) {
    const point = getPointerPosition(event);

    if (!crossPageDrawingRef.current || !crossPageInteractionRef.current) {
      const overlay = overlayRef.current;
      if (overlay) {
        overlay.style.cursor =
          hitTestCrossPage(point).cursor || "crosshair";
      }
      return;
    }

    event.preventDefault();

    const interaction = crossPageInteractionRef.current;
    const start = interaction.startPoint;
    const dx = point.x - start.x;
    const dy = point.y - start.y;
    let nextCrop;

    if (interaction.type === "draw") {
      nextCrop = {
        x: Math.min(start.x, point.x),
        y: Math.min(start.y, point.y),
        width: Math.abs(point.x - start.x),
        height: Math.abs(point.y - start.y)
      };
    } else if (interaction.type === "move") {
      const overlay = overlayRef.current;
      const original = interaction.startCrop;

      nextCrop = {
        ...original,
        x: clamp(
          original.x + dx,
          0,
          overlay.width - original.width
        ),
        y: clamp(
          original.y + dy,
          0,
          overlay.height - original.height
        )
      };
    } else {
      nextCrop = resizeCropFromHandle(
        interaction.startCrop,
        interaction.handle,
        dx,
        dy
      );
    }

    crossPageDraftRef.current = nextCrop;
    setCrossPageDraft(nextCrop);
    redrawCrossPageOverlay(nextCrop);
    updateCrossPagePreview(nextCrop, false);
  }

  async function endCrossPageCrop(event) {
    if (!crossPageDrawingRef.current) return;

    event.preventDefault();
    crossPageDrawingRef.current = false;
    crossPageInteractionRef.current = null;

    const draft = crossPageDraftRef.current;

    if (!draft || draft.width < 10 || draft.height < 10) {
      crossPageDraftRef.current = null;
      crossPageDraftBlobRef.current = null;
      setCrossPageDraft(null);
      redrawCrossPageOverlay(null);
      setStatus("La continuación fue demasiado pequeña.");
      return;
    }

    await updateCrossPagePreview(draft, true);

    setStatus(
      `Continuación de la página ${pageNumber} lista. Ajusta las barritas si hace falta y luego confírmala.`
    );
  }

  async function startNextPageContinuation() {
    if (!previewBlob || !pdf) {
      setStatus("Primero deja lista la parte actual de la pregunta.");
      return;
    }

    if (pageNumber >= pdf.numPages) {
      setStatus("No existe una página siguiente en este PDF.");
      return;
    }

    if (!crossPageModeRef.current) {
      crossPageOriginRef.current = {
        pageNumber,
        crop: cropRef.current ? { ...cropRef.current } : null,
        samePageBlocks: continuationBlocksRef.current.map((block) => ({
          crop: { ...block.crop }
        }))
      };

      crossPagePartsRef.current = [
        {
          pageNumber,
          imageBlob: previewBlob,
          crop: cropRef.current ? { ...cropRef.current } : null,
          type: "base"
        }
      ];

      crossPageAlternativesRef.current = [
        ...detectedAlternatives
      ];

      crossPageModeRef.current = true;
      setCrossPageMode(true);
      setCrossPagePartCount(1);
    }

    crossPageDraftRef.current = null;
    crossPageDraftBlobRef.current = null;
    setCrossPageDraft(null);

    setPageNumber((current) => current + 1);
  }

  async function confirmCrossPagePart() {
    const draft = crossPageDraftRef.current;
    const draftBlob =
      crossPageDraftBlobRef.current ||
      (draft ? await createCropBlob(draft) : null);

    if (!draft || !draftBlob) return;

    const currentAlternatives = extractAlternativesInsideCrop(
      pageTextItems,
      draft
    );

    crossPagePartsRef.current = [
      ...crossPagePartsRef.current,
      {
        pageNumber,
        imageBlob: draftBlob,
        crop: { ...draft },
        type: "continuation"
      }
    ];

    crossPageAlternativesRef.current = mergeAlternativeLists(
      crossPageAlternativesRef.current,
      currentAlternatives
    );

    setDetectedAlternatives(crossPageAlternativesRef.current);
    setCrossPagePartCount(crossPagePartsRef.current.length);

    const combinedBlob = await combineImageBlobsVertically(
      crossPagePartsRef.current.map((part) => part.imageBlob)
    );

    if (combinedBlob) replacePreview(combinedBlob);

    crossPageDraftRef.current = null;
    crossPageDraftBlobRef.current = null;
    setCrossPageDraft(null);
    redrawCrossPageOverlay(null);

    setStatus(
      `Página ${pageNumber} añadida a la misma pregunta. Ya puedes aprobarla o continuar otra página.`
    );
  }

  function cancelCrossPageContinuation() {
    crossPageModeRef.current = false;
    crossPageOriginRef.current = null;
    crossPagePartsRef.current = [];
    crossPageAlternativesRef.current = [];
    crossPageDraftRef.current = null;
    crossPageDraftBlobRef.current = null;
    crossPageInteractionRef.current = null;
    crossPageDrawingRef.current = false;

    setCrossPageMode(false);
    setCrossPageDraft(null);
    setCrossPagePartCount(0);

    replacePreview(null);
    setDetectedAlternatives([]);
    redrawOverlay(null);

    setStatus(
      "Se canceló la continuación entre páginas. Selecciona la pregunta nuevamente."
    );
  }

  function beginContinuationCrop(event) {
    if (!pdf || !cropRef.current) return;
    event.preventDefault();

    const point = getPointerPosition(event);
    const current = continuationDraftRef.current;
    const hit = hitTestContinuation(point);

    continuationDrawingRef.current = true;

    if (current && (hit.type === "move" || hit.type === "resize")) {
      continuationInteractionRef.current = {
        type: hit.type,
        handle: hit.handle || null,
        startPoint: point,
        startCrop: { ...current }
      };
      return;
    }

    const initial = {
      x: point.x,
      y: point.y,
      width: 0,
      height: 0
    };

    continuationInteractionRef.current = {
      type: "draw",
      startPoint: point,
      startCrop: initial
    };

    continuationDraftRef.current = initial;
    setContinuationDraft(initial);
    redrawOverlay(cropRef.current);
  }

  function moveContinuationCrop(event) {
    const point = getPointerPosition(event);

    if (!continuationDrawingRef.current || !continuationInteractionRef.current) {
      const overlay = overlayRef.current;
      if (overlay) {
        const hit = hitTestContinuation(point);
        overlay.style.cursor = hit.cursor || "crosshair";
      }
      return;
    }

    event.preventDefault();

    const interaction = continuationInteractionRef.current;
    const start = interaction.startPoint;
    const dx = point.x - start.x;
    const dy = point.y - start.y;
    let nextCrop;

    if (interaction.type === "draw") {
      nextCrop = {
        x: Math.min(start.x, point.x),
        y: Math.min(start.y, point.y),
        width: Math.abs(point.x - start.x),
        height: Math.abs(point.y - start.y)
      };
    } else if (interaction.type === "move") {
      const overlay = overlayRef.current;
      const original = interaction.startCrop;

      nextCrop = {
        ...original,
        x: clamp(
          original.x + dx,
          0,
          overlay.width - original.width
        ),
        y: clamp(
          original.y + dy,
          0,
          overlay.height - original.height
        )
      };
    } else {
      nextCrop = resizeCropFromHandle(
        interaction.startCrop,
        interaction.handle,
        dx,
        dy
      );
    }

    continuationDraftRef.current = nextCrop;
    setContinuationDraft(nextCrop);
    redrawOverlay(cropRef.current);

    const output = createCombinedCropCanvas(
      cropRef.current,
      continuationBlocksRef.current,
      nextCrop
    );

    if (output) {
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = "";
      }
      setPreviewUrl(output.toDataURL("image/jpeg", 0.82));
      setPreviewBlob(null);
    }

    const alternatives = mergeAlternativesFromCrops(
      cropRef.current,
      continuationBlocksRef.current,
      nextCrop
    );
    setDetectedAlternatives(alternatives);
  }

  async function endContinuationCrop(event) {
    if (!continuationDrawingRef.current) return;

    event.preventDefault();
    continuationDrawingRef.current = false;
    continuationInteractionRef.current = null;

    const draft = continuationDraftRef.current;

    if (!draft || draft.width < 10 || draft.height < 10) {
      continuationDraftRef.current = null;
      setContinuationDraft(null);
      redrawOverlay(cropRef.current);
      setStatus("El bloque adicional fue demasiado pequeño.");
      return;
    }

    const blob = await createCombinedCropBlob(
      cropRef.current,
      continuationBlocksRef.current,
      draft
    );

    if (blob) replacePreview(blob);

    setDetectedAlternatives(
      mergeAlternativesFromCrops(
        cropRef.current,
        continuationBlocksRef.current,
        draft
      )
    );

    setStatus(
      "Bloque de continuación listo. Ajusta sus bordes si hace falta y luego confírmalo."
    );
  }

  function handleCanvasDown(event) {
    if (interactionMode === "context" && (savingContext || readingRenderedPageRef.current?.pdf !== pdf || readingRenderedPageRef.current?.pageNumber !== pageNumber)) return;
    if (crossPageModeRef.current) {
      beginCrossPageCrop(event);
    } else if (addingContinuationRef.current) {
      beginContinuationCrop(event);
    } else {
      beginCrop(event);
    }
  }

  function handleCanvasMove(event) {
    if (crossPageModeRef.current) {
      moveCrossPageCrop(event);
    } else if (addingContinuationRef.current) {
      moveContinuationCrop(event);
    } else {
      moveCrop(event);
    }
  }

  function handleCanvasUp(event) {
    if (crossPageModeRef.current) {
      endCrossPageCrop(event);
    } else if (addingContinuationRef.current) {
      endContinuationCrop(event);
    } else {
      endCrop(event);
    }
  }

  function startContinuationBlock() {
    if (!cropRef.current) {
      setStatus("Primero selecciona la parte principal de la pregunta.");
      return;
    }

    addingContinuationRef.current = true;
    setAddingContinuation(true);
    continuationDraftRef.current = null;
    setContinuationDraft(null);

    redrawOverlay(cropRef.current);

    setStatus(
      "Selecciona el bloque donde continúa la misma pregunta. El recorte principal no se modificará."
    );
  }

  async function confirmContinuationBlock() {
    const draft = continuationDraftRef.current;
    if (!draft) return;

    const nextBlocks = [
      ...continuationBlocksRef.current,
      {
        id: `${Date.now()}-${Math.random()}`,
        crop: { ...draft }
      }
    ];

    continuationBlocksRef.current = nextBlocks;
    setContinuationBlocks(nextBlocks);

    continuationDraftRef.current = null;
    setContinuationDraft(null);
    addingContinuationRef.current = false;
    setAddingContinuation(false);

    const blob = await createCombinedCropBlob(
      cropRef.current,
      nextBlocks
    );

    if (blob) replacePreview(blob);

    setDetectedAlternatives(
      mergeAlternativesFromCrops(cropRef.current, nextBlocks)
    );

    redrawOverlay(cropRef.current);

    setStatus(
      `Bloque añadido. La pregunta ahora está formada por ${nextBlocks.length + 1} bloques.`
    );
  }

  function cancelContinuationBlock() {
    continuationDraftRef.current = null;
    setContinuationDraft(null);
    addingContinuationRef.current = false;
    setAddingContinuation(false);

    setDetectedAlternatives(
      mergeAlternativesFromCrops(
        cropRef.current,
        continuationBlocksRef.current
      )
    );

    redrawOverlay(cropRef.current);

    // Restaurar la vista previa sin el borrador.
    (async () => {
      const blob = await createCombinedCropBlob(
        cropRef.current,
        continuationBlocksRef.current
      );
      if (blob) replacePreview(blob);
    })();

    setStatus("Se canceló el bloque adicional.");
  }

  async function removeContinuationBlock(blockId) {
    const nextBlocks = continuationBlocksRef.current.filter(
      (block) => block.id !== blockId
    );

    continuationBlocksRef.current = nextBlocks;
    setContinuationBlocks(nextBlocks);

    setDetectedAlternatives(
      mergeAlternativesFromCrops(cropRef.current, nextBlocks)
    );

    const blob =
      nextBlocks.length > 0
        ? await createCombinedCropBlob(cropRef.current, nextBlocks)
        : await createCropBlob(cropRef.current);

    if (blob) replacePreview(blob);
    redrawOverlay(cropRef.current);

    setStatus("Bloque de continuación eliminado.");
  }

  async function generateCrop() {
    try {
      const localAlternatives = refreshAlternativesForCrop(cropRef.current);
      const blob = await createCropBlob();
      if (!blob) return;
      replacePreview(blob);
      const altText = interactionMode === "question"
        ? ` · ${localAlternatives.length} alternativa(s) detectada(s) dentro del recorte`
        : "";
      setStatus(`Recorte generado${altText}. Revísalo y luego pulsa “Aprobar y guardar”.`);
    } catch (error) {
      console.error(error);
      setStatus("No se pudo generar el recorte.");
    }
  }

  async function approveAndSave() {
    if (!previewBlob || !fileName) return;
    if (keyResolution.conflict && manualCorrectAnswer===null) {setStatus("Las claves no coinciden. Selecciona la respuesta correcta antes de guardar.");return;}

    const cleanNumber = questionNumber.trim();
    if (!cleanNumber) {
      setStatus("Escribe el número de la pregunta antes de guardarla.");
      return;
    }

    try {
      setSaving(true);
      ++automaticSelectionRef.current;
      ++teacherInteractionRef.current;
      const savingPdf = pdf;
      const linkedContext = savedContexts.find(
        (context) => String(context.id) === String(questionContextId)
      );

      const origin = crossPageModeRef.current
        ? crossPageOriginRef.current
        : null;

      const crossPageBlocks = crossPageModeRef.current
        ? crossPagePartsRef.current
            .slice(1)
            .map((part) => ({
              pageNumber: part.pageNumber,
              crop: part.crop ? { ...part.crop } : null,
              acrossPage: true
            }))
        : [];

      const finalAlternatives = crossPageModeRef.current
        ? crossPageAlternativesRef.current
        : detectedAlternatives;

      await saveQuestion({
        pdfName: fileName,
        pageNumber: origin?.pageNumber || pageNumber,
        pages: crossPageModeRef.current
          ? [...new Set(crossPagePartsRef.current.map((part) => part.pageNumber))]
          : [pageNumber],
        questionNumber: cleanNumber,
        imageBlob: previewBlob,
        crop: origin?.crop || cropRef.current,
        continuationBlocks: [
          ...(origin?.samePageBlocks || continuationBlocksRef.current.map((block) => ({
            crop: { ...block.crop }
          }))),
          ...crossPageBlocks
        ],
        alternatives: finalAlternatives,
        correctAnswer: correctAnswer || "",
        contextId: linkedContext?.id || null,
        contextTitle: linkedContext?.title || "",
        createdAt: new Date().toISOString()
      });

      if (currentPdfRef.current !== savingPdf) return;
      const refreshed = await refreshSaved(fileName, false);
      if (currentPdfRef.current !== savingPdf) return;
      replacePreview(null);
      setCrop(null);
      cropRef.current = null;
      setCorrectAnswer(null);
      setDetectedAlternatives([]);
      manuallyEditedAlternativesRef.current=false;
      suggestedCropRef.current=null;
      setHasSuggestedCrop(false);
      setCropAdjusted(false);

      continuationBlocksRef.current = [];
      continuationDraftRef.current = null;
      addingContinuationRef.current = false;
      setContinuationBlocks([]);
      setContinuationDraft(null);
      setAddingContinuation(false);

      crossPageModeRef.current = false;
      crossPageOriginRef.current = null;
      crossPagePartsRef.current = [];
      crossPageAlternativesRef.current = [];
      crossPageDraftRef.current = null;
      crossPageDraftBlobRef.current = null;
      crossPageInteractionRef.current = null;
      crossPageDrawingRef.current = false;
      setCrossPageMode(false);
      setCrossPageDraft(null);
      setCrossPagePartCount(0);

      redrawOverlay(null);

      const contextText = linkedContext ? ` · vinculada a la lectura “${linkedContext.title}”` : "";
      const next = nextUnsavedDetection(navigationItems, refreshed || [], cleanNumber, origin?.pageNumber || pageNumber);
      if (next) {
        // Schedule the real crop selection after React commits the save cleanup.
        setPendingExamJump({pageNumber:next.pageNumber,number:next.number,visualBox:next.visualBox,auditRecovered:next.auditRecovered,alternatives:next.alternatives,forceVision:Boolean(next.needsReview||next.visualBox)});
        setPageNumber(next.pageNumber);
        setStatus(`Pregunta ${cleanNumber} guardada. Abriendo pregunta ${next.number}…`);
      } else {
        setQuestionNumber("");
        setStatus(`Pregunta ${cleanNumber} aprobada y guardada${contextText}. ${examAnalysis.length ? "Selecciona otra pregunta si quedan pendientes." : "Selecciona otra pregunta o página para continuar."}`);
      }
    } catch (error) {
      console.error(error);
      setStatus("No se pudo guardar la pregunta en el navegador.");
    } finally {
      setSaving(false);
    }
  }

  function clearCrop() {
    retainedKeyRef.current=null;
    ++automaticSelectionRef.current;
    manuallyEditedAlternativesRef.current=false;
    setCrop(null);
    cropRef.current = null;
    replacePreview(null);
    setDetectedAlternatives([]);
    setCorrectAnswer(null);

    continuationBlocksRef.current = [];
    continuationDraftRef.current = null;
    addingContinuationRef.current = false;
    setContinuationBlocks([]);
    setContinuationDraft(null);
    setAddingContinuation(false);

    crossPageModeRef.current = false;
    crossPageOriginRef.current = null;
    crossPagePartsRef.current = [];
    crossPageAlternativesRef.current = [];
    crossPageDraftRef.current = null;
    crossPageDraftBlobRef.current = null;
    crossPageInteractionRef.current = null;
    crossPageDrawingRef.current = false;
    setCrossPageMode(false);
    setCrossPageDraft(null);
    setCrossPagePartCount(0);

    redrawOverlay(null);
    setStatus("Selección limpiada. Puedes marcar otra zona.");
  }

  async function createFullPageContext() {
    if (savingContext || isDrawing || !pdf || !fileName) return;
    if (!pdf || !fileName) return;

    try {
      setSavingContext(true);
      const title = contextTitle.trim() || `Lectura ${savedContexts.length + 1}`;
      const imageBlob = await renderPdfPageToBlob(pageNumber);

      const id = await saveContext({
        pdfName: fileName,
        title,
        pages: [{
          pageNumber,
          imageBlob,
          sourceType: "fullPage",
          crop: null
        }],
        createdAt: new Date().toISOString()
      });

      setContextTitle("");
      await refreshContexts(fileName);
      setContextTargetId(String(id));
      setQuestionContextId(String(id));
      setStatus(`“${title}” guardado con la página ${pageNumber} completa.`);
    } catch (error) {
      console.error(error);
      setStatus("No se pudo guardar la página como contexto.");
    } finally {
      setSavingContext(false);
    }
  }

  async function createSelectionContext() {
    if (savingContext || isDrawing || !pdf || !fileName) return;
    if (readingRenderedPageRef.current?.pdf !== pdf || readingRenderedPageRef.current?.pageNumber !== pageNumber) return;
    if (!cropRef.current) {
      setStatus("Selecciona primero el área de la lectura o infografía.");
      return;
    }

    try {
      setSavingContext(true);
      const title = contextTitle.trim() || `Lectura ${savedContexts.length + 1}`;
      const rectangle = { ...cropRef.current };
      const imageBlob = await createCropBlob(rectangle);
      if (!imageBlob) throw new Error("Recorte vacío");

      const id = await saveContext({
        pdfName: fileName,
        title,
        pages: [{
          pageNumber,
          imageBlob,
          sourceType: "selection",
          crop: rectangle
        }],
        createdAt: new Date().toISOString()
      });

      setContextTitle("");
      await refreshContexts(fileName);
      setContextTargetId(String(id));
      setQuestionContextId(String(id));
      clearCrop();
      setStatus(`“${title}” guardado usando la selección de la página ${pageNumber}.`);
    } catch (error) {
      console.error(error);
      setStatus("No se pudo guardar la selección como contexto.");
    } finally {
      setSavingContext(false);
    }
  }

  async function appendCurrentPageToContext() {
    if (savingContext || isDrawing || !pdf || !fileName) return;
    if (!contextTargetId) {
      setStatus("Selecciona primero la lectura a la que deseas añadir la página.");
      return;
    }

    try {
      setSavingContext(true);
      const imageBlob = await renderPdfPageToBlob(pageNumber);
      const result = await addPageToContext(Number(contextTargetId), {
        pageNumber,
        imageBlob,
        sourceType: "fullPage",
        crop: null
      });

      if (result.duplicated) {
        setStatus(`La página ${pageNumber} ya está dentro de esa lectura.`);
      } else {
        await refreshContexts(fileName);
        setStatus(`Página ${pageNumber} añadida a la lectura.`);
      }
    } catch (error) {
      console.error(error);
      setStatus("No se pudo añadir la página a la lectura.");
    } finally {
      setSavingContext(false);
    }
  }

  async function appendSelectionToContext() {
    if (savingContext || isDrawing || !pdf || !fileName) return;
    if (readingRenderedPageRef.current?.pdf !== pdf || readingRenderedPageRef.current?.pageNumber !== pageNumber) return;
    if (!contextTargetId) {
      setStatus("Selecciona primero la lectura.");
      return;
    }
    if (!cropRef.current) {
      setStatus("Selecciona el área que deseas añadir a la lectura.");
      return;
    }

    try {
      setSavingContext(true);
      const rectangle = { ...cropRef.current };
      const imageBlob = await createCropBlob(rectangle);
      if (!imageBlob) throw new Error("Recorte vacío");
      const result = await addPageToContext(Number(contextTargetId), {
        pageNumber,
        imageBlob,
        sourceType: "selection",
        crop: rectangle
      });

      if (result.duplicated) {
        setStatus(`Esta selección de la página ${pageNumber} ya está registrada en esa lectura.`);
      } else {
        await refreshContexts(fileName);
        clearCrop();
        setStatus(`Selección de la página ${pageNumber} añadida a la lectura.`);
      }
    } catch (error) {
      console.error(error);
      setStatus("No se pudo añadir la selección a la lectura.");
    } finally {
      setSavingContext(false);
    }
  }

  async function setSavedQuestionAnswer(question, letter) {
    const normalized = String(letter || "")
      .trim()
      .toUpperCase();

    const nextAnswer =
      question.correctAnswer === normalized
        ? ""
        : normalized;

    try {
      setAnswerSavingId(question.id);

      await updateQuestionCorrectAnswer(
        question.id,
        nextAnswer
      );

      setSavedQuestions((current) =>
        current.map((item) =>
          item.id === question.id
            ? {
                ...item,
                correctAnswer: nextAnswer
              }
            : item
        )
      );

      setStatus(
        nextAnswer
          ? `Pregunta ${question.questionNumber}: respuesta correcta ${nextAnswer} guardada localmente.`
          : `Pregunta ${question.questionNumber}: respuesta correcta eliminada.`
      );
    } catch (error) {
      console.error(error);
      setStatus(
        "No se pudo actualizar la respuesta correcta."
      );
    } finally {
      setAnswerSavingId(null);
    }
  }

  async function removeSaved(question) {
    const ok = window.confirm(`¿Eliminar la pregunta ${question.questionNumber} guardada?`);
    if (!ok) return;

    await deleteQuestion(question.id);
    await refreshSaved(fileName);
    setStatus(`Pregunta ${question.questionNumber} eliminada.`);
  }

  async function renameSaved(question) {
    const next = window.prompt("Nuevo número de pregunta:", question.questionNumber);
    if (next === null) return;
    const value = next.trim();
    if (!value) return;

    await updateQuestionNumber(question.id, value);
    await refreshSaved(fileName);
    setStatus(`Pregunta actualizada a ${value}.`);
  }

  async function changeSavedQuestionContext(question, nextId) {
    const context = savedContexts.find((item) => String(item.id) === String(nextId));

    await updateQuestionContext(
      question.id,
      context?.id || null,
      context?.title || ""
    );
    await refreshSaved(fileName);
    setStatus(
      context
        ? `Pregunta ${question.questionNumber} vinculada a la lectura “${context.title}”.`
        : `Pregunta ${question.questionNumber} quedó sin lectura.`
    );
  }

  async function renameContext(context) {
    const next = window.prompt("Nombre de la lectura:", context.title);
    if (next === null) return;
    const value = next.trim();
    if (!value) return;

    await updateContextTitle(context.id, value);
    await Promise.all([
      refreshContexts(fileName),
      refreshSaved(fileName)
    ]);
    setStatus(`Lectura actualizada a “${value}”.`);
  }

  async function removeContext(context) {
    const ok = window.confirm(
      `¿Eliminar “${context.title}”? Las preguntas vinculadas no se eliminarán, solo quedarán sin lectura.`
    );
    if (!ok) return;

    await deleteContext(context.id);

    if (String(questionContextId) === String(context.id)) {
      setQuestionContextId("");
    }
    if (String(contextTargetId) === String(context.id)) {
      setContextTargetId("");
    }

    await Promise.all([
      refreshContexts(fileName),
      refreshSaved(fileName)
    ]);
    setStatus(`Lectura “${context.title}” eliminada.`);
  }

  async function analyzeWholeExam() {
    if (!pdf || examAnalysisRunning) return;

    if (crossPageModeRef.current || addingContinuationRef.current) {
      setStatus(
        "Termina primero la pregunta que estás editando antes de analizar todo el examen."
      );
      return;
    }

    examAnalysisCancelRef.current = false;
    setExamAnalysisRunning(true);
    setExamAnalysisOpen(true);
    setExamAnalysis([]);
    setExamAnalysisProgress({ current: 0, total: pdf.numPages });
    setExamAnalysisMeta({
      pagesWithoutText: 0,
      pagesWithTextNoQuestions: 0,
      errors: 0
    });
    setStatus(
      `Analizando ${pdf.numPages} página(s) localmente en tu navegador...`
    );

    const collected = [];
    const auditPages = new Map();
    const expected = questionId(examConfig.evaluation?.expectedQuestions);
    const optionCount = Number(examConfig.evaluation?.optionCount)||0;
    let pagesWithoutText = 0;
    let pagesWithTextNoQuestions = 0;
    let errors = 0;
    let ocrFailed = false;
    let visionFailed = false;
    let visualReviewed = 0;

    try {
      for (let pageIndex = 1; pageIndex <= pdf.numPages; pageIndex += 1) {
        if (examAnalysisCancelRef.current || currentPdfRef.current !== pdf) break;

        try {
          const page = await pdf.getPage(pageIndex);
          const analysisScale = 1.35;
          const viewport = page.getViewport({ scale: analysisScale });
          const textContent = await page.getTextContent();

          let mappedItems = textContent.items
            .filter((item) => normalizePdfText(item.str))
            .map((item) => {
              const tx = pdfjsLib.Util.transform(
                viewport.transform,
                item.transform
              );
              const height = Math.max(8, Math.hypot(tx[2], tx[3]));
              const width = Math.max(
                2,
                Number(item.width || 0) * analysisScale
              );
              const x = tx[4];
              const top = tx[5] - height;

              return {
                text: normalizePdfText(item.str),
                x,
                top,
                width,
                height,
                right: x + width,
                bottom: top + height
              };
            });

          let lines = groupTextItemsIntoLines(mappedItems);
          let usedOcr = false;
          if (examAnalysisCancelRef.current || currentPdfRef.current !== pdf) break;
          if (!lines.length && !ocrFailed) {
            setStatus(`Reconociendo página escaneada ${pageIndex} de ${pdf.numPages} mediante OCR local…`);
            try {
              mappedItems = scaleOcrItems(await getOcrPageItems(pdf, pageIndex), analysisScale);
              lines = groupTextItemsIntoLines(mappedItems);
              usedOcr = true;
            } catch (ocrError) {
              ocrFailed = true;
              console.warn(`OCR no disponible en página ${pageIndex}`, ocrError);
            }
          }
          if (examAnalysisCancelRef.current || currentPdfRef.current !== pdf) break;

          const instructionsOnly=instructionOnlyPage(mappedItems);
          const nativeDetections = lines.length ? buildPageDetections(lines,mappedItems,viewport.width,viewport.height) : [];
          let detections = usedOcr ? markOcrReview(nativeDetections) : nativeDetections;
          const anchors=marginAnchors(mappedItems,viewport.width,viewport.height);
          if(!instructionsOnly)auditPages.set(pageIndex,{anchors});
          let visualForKeys=[];
          if (!instructionsOnly && !visionFailed && shouldReviewExamPage({enabled:visionEnabledRef.current,full:visionFullRef.current,usedOcr,detections})) {
            setStatus(`Gemini revisando página ${pageIndex} de ${pdf.numPages}…`);
            try {
              const v=await getVisionPage(pdf,pageIndex,readPortalSession());
              if(examAnalysisCancelRef.current || currentPdfRef.current !== pdf) break;
              visualReviewed++;
              if(visionEnabledRef.current) { visualForKeys=v.questions; detections=mergeVisualDetections(detections,v.questions,viewport.width,viewport.height); }
            }catch(error){visionFailed=true;console.warn("Gemini no disponible; se conserva el mapa local",error.message);}
          }
          if (!lines.length && !detections.length) pagesWithoutText += 1;
          else if (!detections.length) pagesWithTextNoQuestions += 1;
          detections.forEach(detection=>{
            const visual=visualForKeys.find(v=>String(v.number)===String(detection.number));
            let keyAlternatives;
            if(visual && !usedOcr){
              const [y1,x1,y2,x2]=visual.box;
              const box={x:x1*viewport.width/1000,y:y1*viewport.height/1000,width:(x2-x1)*viewport.width/1000,height:(y2-y1)*viewport.height/1000};
              const heads=namedQuestionNumbers(mappedItems.filter(i=>i.x+i.width/2>=box.x&&i.x+i.width/2<=box.x+box.width&&i.top+i.height/2>=box.y&&i.top+i.height/2<=box.y+box.height));
              if(heads.length===1 && String(Number(heads[0]))===String(Number(detection.number))) keyAlternatives=withLocalEvidence(visual.options,extractAlternativesInsideCrop(mappedItems,box));
            }
            collected.push({pageNumber:pageIndex,number:detection.number,printedHeading:usedOcr?null:namedQuestionNumbers(mappedItems).includes(String(Number(detection.number))),keyAlternatives,alternatives:detection.alternatives||[],detectedLetters:detection.detectedLetters||[],missingLetters:detection.missingLetters||[],confidence:detection.confidence||"revisar",needsReview:Boolean(detection.needsReview),column:detection.column||"single",source:detection.source||(usedOcr?"ocr":"pdf"),visualBox:detection.visualBox||null,auditBox:detection.visualBox||cropBox(detection.crop,viewport.width,viewport.height),visualComparison:detection.visualComparison||null});
          });
        } catch (pageError) {
          console.error(`Error analizando página ${pageIndex}`, pageError);
          errors += 1;
        }

        if (currentPdfRef.current !== pdf) return;
        const sorted = [...collected].sort((a, b) => {
          if (a.pageNumber !== b.pageNumber) {
            return a.pageNumber - b.pageNumber;
          }
          const aNum = Number(a.number);
          const bNum = Number(b.number);
          if (Number.isFinite(aNum) && Number.isFinite(bNum)) {
            return aNum - bNum;
          }
          return String(a.number).localeCompare(String(b.number));
        });

        setExamAnalysis(sorted);
        setExamAnalysisProgress({
          current: pageIndex,
          total: pdf.numPages
        });
        setExamAnalysisMeta({
          pagesWithoutText,
          pagesWithTextNoQuestions,
          errors
        });

        // Ceder brevemente el hilo evita congelar la interfaz en PDFs largos.
        await new Promise((resolve) => setTimeout(resolve, 0));
      }

      if (currentPdfRef.current !== pdf) return;
      // V37.3: look for omitted numbers after the first pass. Only revisit suspect pages.
      const plan=auditPlan(collected,auditPages,expected);
      let auditReviewed=0;
      if(!examAnalysisCancelRef.current && visionEnabledRef.current && !visionFailed){
        for(const task of plan.pages){
          if(examAnalysisCancelRef.current || currentPdfRef.current!==pdf || !visionEnabledRef.current)break;
          setStatus(`Auditoría de secuencia: Gemini revisando página ${task.page} (${task.numbers.join(", ")})…`);
          try{
            const visual=await getVisionPage(pdf,task.page,readPortalSession(),{audit:true});
            if(examAnalysisCancelRef.current || currentPdfRef.current!==pdf || !visionEnabledRef.current)break;
            const own=collected.filter(q=>q.pageNumber===task.page);
            const repaired=mergeAuditPage(own,visual.questions,auditPages.get(task.page).anchors,task.numbers,expected,optionCount);
            // A number recovered on another page is a conflict, not an automatic reassignment.
            const other=collected.filter(q=>q.pageNumber!==task.page);
            const next=[...other,...repaired.map(q=>({...q,pageNumber:task.page}))].sort((a,b)=>a.pageNumber-b.pageNumber||Number(a.number)-Number(b.number));
            const duplicates=new Set(sequenceReport(next,expected).duplicates);
            collected.splice(0,collected.length,...next.map(q=>duplicates.has(questionId(q.number))?{...q,needsReview:true,confidence:"revisar"}:q));
            auditReviewed++;setExamAnalysis([...collected]);
          }catch(error){visionFailed=true;console.warn("Auditoría Gemini interrumpida",error.message);break;}
        }
      }
      if(currentPdfRef.current!==pdf)return;
      // Keep grouped/duplicated native detections flagged even when Gemini is disabled.
      const remainingReport=sequenceReport(visibleDetections(collected,discardedDetections),expected);
      const duplicateSet=new Set(remainingReport.duplicates);
      for(let i=0;i<collected.length;i++){
        const q=collected[i],anchors=auditPages.get(q.pageNumber)?.anchors||[];
        if(duplicateSet.has(questionId(q.number))||groupedNumbers([q],anchors).length)collected[i]={...q,needsReview:true,confidence:"revisar"};
      }
      setExamAnalysis([...collected]);
      const wasCancelled = examAnalysisCancelRef.current;
      const reviewCount = collected.filter((item) => item.needsReview).length;

      setStatus(
        wasCancelled
          ? `Análisis detenido: ${collected.length} pregunta(s) encontradas hasta ahora.`
          : `Análisis completo: ${collected.length} pregunta(s) encontradas · ${reviewCount} para revisar.${visionEnabled ? ` Gemini: ${visualReviewed} página(s) revisadas + ${auditReviewed} de auditoría.${visionFailed ? " No disponible en parte del análisis; se conservó el método local." : ""}` : ""}`
      );
    } finally {
      if (currentPdfRef.current === pdf) {
        setExamAnalysisRunning(false);
        examAnalysisCancelRef.current = false;
      }
    }
  }


  async function buildBulkPageData(targetPageNumber) {
    const page = await pdf.getPage(targetPageNumber);
    const analysisScale = 1.35;
    const viewport = page.getViewport({ scale: analysisScale });
    const textContent = await page.getTextContent();

    const mappedItems = textContent.items
      .filter((item) => normalizePdfText(item.str))
      .map((item) => {
        const tx = pdfjsLib.Util.transform(
          viewport.transform,
          item.transform
        );

        const height = Math.max(8, Math.hypot(tx[2], tx[3]));
        const width = Math.max(
          2,
          Number(item.width || 0) * analysisScale
        );
        const x = tx[4];
        const top = tx[5] - height;

        return {
          text: normalizePdfText(item.str),
          x,
          top,
          width,
          height,
          right: x + width,
          bottom: top + height
        };
      });

    const lines = groupTextItemsIntoLines(mappedItems);
    const detections = buildPageDetections(
      lines,
      mappedItems,
      viewport.width,
      viewport.height
    );

    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);

    await page.render({
      canvasContext: canvas.getContext("2d"),
      viewport
    }).promise;

    return {
      canvas,
      mappedItems,
      detections
    };
  }

  async function cropCanvasToBlob(sourceCanvas, rectangle) {
    if (!sourceCanvas || !rectangle) return null;

    const x = Math.max(0, Math.floor(rectangle.x));
    const y = Math.max(0, Math.floor(rectangle.y));
    const width = Math.min(
      sourceCanvas.width - x,
      Math.max(1, Math.floor(rectangle.width))
    );
    const height = Math.min(
      sourceCanvas.height - y,
      Math.max(1, Math.floor(rectangle.height))
    );

    if (width <= 1 || height <= 1) return null;

    const output = document.createElement("canvas");
    output.width = width;
    output.height = height;

    output.getContext("2d").drawImage(
      sourceCanvas,
      x,
      y,
      width,
      height,
      0,
      0,
      width,
      height
    );

    return canvasToBlob(output, "image/png", 1);
  }

  async function saveRemainingHighConfidenceQuestions() {
    if (!pdf || bulkSaveRunning || examAnalysisRunning || !examAnalysis.length) return;

    const savedNumbers = new Set(
      savedQuestions.map((question) =>
        String(questionId(question.questionNumber)||question.questionNumber)
      )
    );


    const remaining = examAnalysis
      .filter(
        (item) =>
          !item.needsReview &&
          !savedNumbers.has(String(questionId(item.number)||item.number))
      )
      .sort((a, b) => {
        if (a.pageNumber !== b.pageNumber) {
          return a.pageNumber - b.pageNumber;
        }

        const aNum = Number(a.number);
        const bNum = Number(b.number);

        if (Number.isFinite(aNum) && Number.isFinite(bNum)) {
          return aNum - bNum;
        }

        return String(a.number).localeCompare(String(b.number));
      });

    if (!remaining.length) {
      setStatus("Todas las preguntas detectadas ya están guardadas.");
      return;
    }

    const confirmed = window.confirm(
      `Se guardarán ${remaining.length} pregunta(s) de confianza alta. Las demás quedarán pendientes. ¿Continuar?`
    );

    if (!confirmed) return;

    setBulkSaveRunning(true);
    setBulkSaveFailed([]);
    setBulkSaveProgress({
      current: 0,
      total: remaining.length,
      question: ""
    });

    setStatus(
      `Guardando ${remaining.length} pregunta(s) de confianza alta localmente...`
    );

    const failed = [];
    let completed = 0;

    try {
      const byPage = new Map();

      remaining.forEach((item) => {
        if (!byPage.has(item.pageNumber)) {
          byPage.set(item.pageNumber, []);
        }
        byPage.get(item.pageNumber).push(item);
      });

      for (const [targetPageNumber, items] of byPage.entries()) {
        let pageData;

        try {
          pageData = await buildBulkPageData(targetPageNumber);
        } catch (error) {
          console.error(
            `No se pudo preparar página ${targetPageNumber}`,
            error
          );

          items.forEach((item) => {
            failed.push({
              pageNumber: item.pageNumber,
              number: item.number,
              reason: "No se pudo procesar la página"
            });
            completed += 1;
          });

          setBulkSaveProgress({
            current: completed,
            total: remaining.length,
            question: ""
          });

          continue;
        }

        for (const item of items) {
          setBulkSaveProgress({
            current: completed,
            total: remaining.length,
            question: String(item.number)
          });

          try {
            const detection = pageData.detections.find(
              (candidate) =>
                String(candidate.number) === String(item.number)
            );

            if (!detection?.crop || detection.needsReview) {
              throw new Error(
                "La pregunta dejó de cumplir los criterios de confianza alta"
              );
            }

            const strictAlternatives =
              extractAlternativesInsideCrop(
                pageData.mappedItems,
                detection.crop
              );

            const auditAnchors=marginAnchors(pageData.mappedItems,pageData.canvas.width,pageData.canvas.height);
            if(groupedNumbers([{number:item.number,auditBox:cropBox(detection.crop,pageData.canvas.width,pageData.canvas.height)}],auditAnchors).length)throw new Error("El recorte contiene otro encabezado de pregunta");
            if (!bulkOptionCount(strictAlternatives,0)) {
              throw new Error("No se confirmó un conjunto completo de alternativas A–D o A–E");
            }

            const imageBlob = await cropCanvasToBlob(
              pageData.canvas,
              detection.crop
            );

            if (!imageBlob) {
              throw new Error("No se pudo generar el recorte");
            }

            await saveQuestion({
              pdfName: fileName,
              pageNumber: targetPageNumber,
              pages: [targetPageNumber],
              questionNumber: String(item.number),
              imageBlob,
              crop: { ...detection.crop },
              continuationBlocks: [],
              alternatives: strictAlternatives,
              correctAnswer: (() => {
                if (!activeSolutionCandidates) return "";
                const decision = draftSolutionDecision(activeSolutionCandidates, item.number, strictAlternatives, savedQuestions, blockedSolutionNumbers);
                return decision.state === "ready" ? decision.letter : "";
              })(),
              contextId: null,
              contextTitle: "",
              autoSaved: true,
              confidence: "alta",
              createdAt: new Date().toISOString()
            });
          } catch (error) {
            console.error(
              `Pregunta ${item.number} no se guardó automáticamente`,
              error
            );

            failed.push({
              pageNumber: item.pageNumber,
              number: item.number,
              reason: error?.message || "Necesita revisión", configuration: Boolean(error?.configuration)
            });
          }

          completed += 1;

          setBulkSaveProgress({
            current: completed,
            total: remaining.length,
            question: String(item.number)
          });

          // Ceder el hilo mantiene la interfaz fluida.
          await new Promise((resolve) =>
            window.setTimeout(resolve, 0)
          );
        }
      }

      await refreshSaved(fileName);

      if (failed.length) {
        const failedNumbers = new Set(
          failed.filter(bulkFailureNeedsReview).map((item) => `${item.pageNumber}:${questionId(item.number)}`)
        );

        setExamAnalysis((current) =>
          current.map((item) =>
            failedNumbers.has(`${item.pageNumber}:${questionId(item.number)}`)
              ? {
                  ...item,
                  needsReview: true,
                  confidence: "revisar"
                }
              : item
          )
        );

        setBulkSaveFailed(failed);
        if(failedNumbers.size) setExamAnalysisFilter("review");
        setStatus(`Guardado automático terminado. ${remaining.length-failed.length} guardada(s); ${failed.length} pendientes. Consulta el motivo en el mapa.`);
      } else {
        setBulkSaveFailed([]);
        setStatus(
          `Listo: ${remaining.length} pregunta(s) de confianza alta guardadas automáticamente y en orden.`
        );
      }
    } finally {
      setBulkSaveRunning(false);
      setBulkSaveProgress({
        current: 0,
        total: 0,
        question: ""
      });
    }
  }

  function stopWholeExamAnalysis() {
    examAnalysisCancelRef.current = true;
    setStatus("Deteniendo el análisis después de la página actual...");
  }

  function scrollToQuestionWorkspace() {
    window.requestAnimationFrame(() => {
      window.setTimeout(() => {
        const target = questionWorkspaceRef.current;
        if (!target) return;

        const top =
          target.getBoundingClientRect().top +
          window.scrollY -
          18;

        window.scrollTo({
          top: Math.max(0, top),
          behavior: "smooth"
        });
      }, 70);
    });
  }

  function openExamDetection(item, forceVision = true) {
    if (!item) return;
    if (addingContinuationRef.current || crossPageModeRef.current || saving || isDrawing) {setStatus("Termina o cancela la edición antes de cambiar de pregunta.");return;}
    if (cropRef.current && (cropAdjusted || manuallyEditedAlternativesRef.current || manualCorrectAnswer!==null || continuationBlocksRef.current.length) && !window.confirm("¿Cambiar de pregunta sin guardar los ajustes actuales?")) return;
    ++automaticSelectionRef.current;

    setInteractionMode("question");
    if(examAnalysis.length) setExamAnalysisOpen(true);
    setPendingExamJump({
      pageNumber: item.pageNumber,
      number: item.number,
      visualBox:item.visualBox,
      auditRecovered:item.auditRecovered,
      alternatives:item.alternatives,
      forceVision
    });

    scrollToQuestionWorkspace();

    if (pageNumber !== item.pageNumber) {
      setPageNumber(item.pageNumber);
      setStatus(
        `Abriendo página ${item.pageNumber} · Pregunta ${item.number}...${visionEnabled && forceVision ? " · Revisando con Gemini al cargar la página." : ""}`
      );
      return;
    }

    if (pageDetectionsPage === item.pageNumber) {
      const matches = pageDetections.filter(detection => String(detection.number) === String(item.number));

      if (matches.length === 1 && !(visionEnabled && item.auditRecovered && item.visualBox)) {
        setPendingExamJump(null);
        applyDetectedQuestion(matches[0], false, forceVision);
      }
    }
  }

  function visualDetection(q) {
    const canvas=canvasRef.current;if(!canvas)return null;
    const local=pageDetections.filter(d=>String(Number(d.number))===String(Number(q.number)));
    const [y1,x1,y2,x2]=q.box;
    const rectangle={x:Math.floor(x1*canvas.width/1000),y:Math.floor(y1*canvas.height/1000),width:Math.ceil((x2-x1)*canvas.width/1000),height:Math.ceil((y2-y1)*canvas.height/1000)};
    rectangle.width=Math.min(rectangle.width,canvas.width-rectangle.x);rectangle.height=Math.min(rectangle.height,canvas.height-rectangle.y);
    const headingItems=pageTextItems.filter(i=>/^PREGUNTA\s*(?:N[.°º]*\s*)?\d{1,3}\b/i.test(i.text));
    const own=headingItems.filter(i=>String(Number(extractQuestionNumber(i.text)))===String(Number(q.number)));
    const inside=i=>i.x+i.width/2>=rectangle.x && i.x+i.width/2<=rectangle.x+rectangle.width && i.top+i.height/2>=rectangle.y && i.top+i.height/2<=rectangle.y+rectangle.height;
    const localInside=(item)=>{const c=local[0]?.crop;return c && item.x+item.width/2>=c.x && item.x+item.width/2<=c.x+c.width && item.top+item.height/2>=c.y && item.top+item.height/2<=c.y+c.height;};
    const localAnchorSafe=own.length===0 || (own.length===1 && localInside(own[0]) && !headingItems.some(i=>i!==own[0]&&localInside(i)));
    if(local.length===1 && localAnchorSafe && (preferWideNativeCrop(local[0],q,canvas.width,canvas.height) || (local[0].independentLanes && !local[0].needsReview &&
      local[0].detectedLetters?.join('')===q.options.map(o=>o.letter).sort().join('')))) return {...local[0],visualAlternatives:q.options};
    if(local.length===1 && own.length===1 && (!inside(own[0]) || headingItems.some(i=>i!==own[0]&&inside(i)))) return {...local[0],needsReview:true};
    return {number:q.number,crop:rectangle,alternatives:withLocalEvidence(q.options,extractAlternativesInsideCrop(pageTextItems,rectangle)),needsReview:true,source:"gemini"};
  }

  async function applyDetectedQuestion(detection, explicitVisual = false, forceVision = false) {
    if (!detection?.crop) return;
    // V36.7: show the available crop before waiting for a remote request.
    const selection = ++automaticSelectionRef.current;
    const interaction = teacherInteractionRef.current;
    let deferredVisual = null;
    let visualOutcome = explicitVisual && detection.source==="gemini" ? "applied" : "local";
    const reportVision = (state, detail="") => setQuestionVisionStatus({pdf,page:pageNumber,number:String(detection.number),selection,state,detail});
    if (!explicitVisual && visionEnabled && (forceVision || detection.needsReview || detection.missingLetters?.length || !["ABCD","ABCDE"].includes((detection.detectedLetters||detection.alternatives?.map(a=>a.letter)||[]).slice().sort().join("")))) {
      const currentVisual = visualPage?.pdf===pdf && visualPage?.page===pageNumber ? visualPage : null;
      if (currentVisual && !currentVisual.busy && !currentVisual.error) {
        const q=currentVisual.questions.find(v=>String(Number(v.number))===String(Number(detection.number)));
        if(q) detection=visualDetection(q)||detection;
        visualOutcome = q ? (detection.source==="gemini" ? "applied" : "checked") : "no-match";
      } else if ((!examAnalysisRunning || forceVision) && !crossPageModeRef.current && !addingContinuationRef.current) {
        // The existing service deduplicates requests and reads persistent cache.
        deferredVisual = getVisionPage(pdf,pageNumber,readPortalSession()).catch(error=>({error:error.message||"Gemini no disponible"}));
      }
    }

    reportVision(deferredVisual ? "busy" : visualOutcome);
    const rectangle = { ...detection.crop };
    manuallyEditedAlternativesRef.current=false;

    setInteractionMode("question");

    continuationBlocksRef.current = [];
    continuationDraftRef.current = null;
    addingContinuationRef.current = false;
    setContinuationBlocks([]);
    setContinuationDraft(null);
    setAddingContinuation(false);

    crossPageModeRef.current = false;
    crossPageOriginRef.current = null;
    crossPagePartsRef.current = [];
    crossPageAlternativesRef.current = [];
    crossPageDraftRef.current = null;
    crossPageDraftBlobRef.current = null;
    setCrossPageMode(false);
    setCrossPageDraft(null);
    setCrossPagePartCount(0);

    setQuestionNumber(String(detection.number));
    setCorrectAnswer(null);
    setQuestionContextId(
      keepContextForNext ? questionContextId : ""
    );
    const strictAlternatives = detection.source === "gemini" && Array.isArray(detection.alternatives)
      ? detection.alternatives
      : detection.visualAlternatives ? withLocalEvidence(detection.visualAlternatives,extractAlternativesInsideCrop(pageTextItems, rectangle)) : extractAlternativesInsideCrop(pageTextItems, rectangle);
    // Never leave the previous question's image available for approval.
    replacePreview(null);
    setDetectedAlternatives(strictAlternatives);
    setCrop(rectangle);
    cropRef.current = rectangle;
    suggestedCropRef.current = { ...rectangle };
    setHasSuggestedCrop(true);
    setCropAdjusted(false);
    redrawOverlay(rectangle);

    try {
      const blob = await createCropBlob(rectangle);
      if (selection!==automaticSelectionRef.current || currentPdfRef.current!==pdf || visiblePageRef.current!==pageNumber || cropRef.current!==rectangle) {
        if(deferredVisual && selection===automaticSelectionRef.current && currentPdfRef.current===pdf && visiblePageRef.current===pageNumber) reportVision("preserved");
        return;
      }
      if (blob) replacePreview(blob);

      const altCount = strictAlternatives.length;
      const reviewText = detection.needsReview ? " · conviene revisar los límites" : "";
      setStatus(`Pregunta ${detection.number} seleccionada automáticamente · ${altCount} alternativa(s) detectada(s)${reviewText}.${deferredVisual ? " Gemini está revisando; puedes trabajar sin esperar." : " Puedes ajustar el rectángulo desde sus bordes."}`);
    } catch (error) {
      console.error(error);
      if (selection===automaticSelectionRef.current && cropRef.current===rectangle) setStatus("Se detectó la pregunta, pero no pude generar la vista previa automática.");
    }

    if (!deferredVisual) return;
    const stillCurrent = () => selection===automaticSelectionRef.current &&
      interaction===teacherInteractionRef.current && currentPdfRef.current===pdf &&
      visiblePageRef.current===pageNumber && cropRef.current===rectangle &&
      visionEnabledRef.current && !crossPageModeRef.current && !addingContinuationRef.current &&
      !cropInteractionRef.current && !continuationBlocksRef.current.length;
    const result = await deferredVisual;
    if (!stillCurrent()) {
      if(selection===automaticSelectionRef.current && currentPdfRef.current===pdf && visiblePageRef.current===pageNumber) reportVision("preserved");
      return;
    }
    if(result?.error){reportVision("error",result.error);setStatus("Gemini no disponible. Se conserva el recorte local.");return;}
    const q=result?.questions?.find(v=>String(Number(v.number))===String(Number(detection.number)));
    const improved=q ? visualDetection(q) : null;
    if (!improved?.crop || improved.source!=="gemini") {
      if(improved?.visualAlternatives) setDetectedAlternatives(withLocalEvidence(improved.visualAlternatives,extractAlternativesInsideCrop(pageTextItems,rectangle)));
      reportVision(q ? "checked" : "no-match");
      setStatus(`Pregunta ${detection.number}: se conserva el recorte local. Puedes ajustar sus límites.`);
      return;
    }
    const nextRectangle={...improved.crop};
    try {
      // Prepare the replacement off-screen; commit image and coordinates together.
      const nextBlob=await createCropBlob(nextRectangle);
      if (!stillCurrent()) {if(selection===automaticSelectionRef.current && currentPdfRef.current===pdf && visiblePageRef.current===pageNumber) reportVision("preserved");return;}
      if(!nextBlob){reportVision("error","No se pudo preparar la vista previa");return;}
      cropRef.current=nextRectangle;
      suggestedCropRef.current={...nextRectangle};
      setCrop(nextRectangle);
      setDetectedAlternatives(improved.alternatives);
      redrawOverlay(nextRectangle);
      replacePreview(nextBlob);
      reportVision("applied");
      setStatus(`Pregunta ${detection.number}: revisión visual aplicada automáticamente · ${improved.alternatives.length} alternativa(s). Comprueba los límites antes de guardar.`);
    } catch (error) {
      if (stillCurrent()) {reportVision("error","No se pudo preparar el recorte visual.");setStatus("No se pudo preparar el recorte visual. Se conserva la selección local.");}
    }
  }

  function chooseQuestionMode() {
    if (savingContext) return;
    setInteractionMode("question");
    setStatus("Modo pregunta: selecciona manualmente o usa una detección automática.");
  }

  function chooseContextMode() {
    if (savingContext || navigationBlocked) return;
    if (continuationBlocksRef.current.length) {
      if (!window.confirm("¿Cambiar a lectura y descartar los bloques de pregunta sin guardar?")) return;
      clearCrop();
    }
    setInteractionMode("context");
    setStatus("Modo lectura: puedes guardar la página completa o una selección.");
  }

  function previousPage() {
    if (!pdf || navigationBlocked || examAnalysisRunning || bulkSaveRunning || savingContext || continuationBlocksRef.current.length) return;
    const target = pageNumber + (-1);
    if (target < 1 || target > pdf.numPages) return;
    if (cropRef.current && !window.confirm("¿Cambiar de página? Se perderá la selección sin guardar.")) return;
    ++automaticSelectionRef.current;
    ++teacherInteractionRef.current;
    setPageNumber(target);
  }

  function nextPage() {
    if (!pdf || navigationBlocked || examAnalysisRunning || bulkSaveRunning || savingContext || continuationBlocksRef.current.length) return;
    const target = pageNumber + (1);
    if (target < 1 || target > pdf.numPages) return;
    if (cropRef.current && !window.confirm("¿Cambiar de página? Se perderá la selección sin guardar.")) return;
    ++automaticSelectionRef.current;
    ++teacherInteractionRef.current;
    setPageNumber(target);
  }

  const savedQuestionNumberSet = new Set(
    savedQuestions.map((question) => String(question.questionNumber))
  );

  // UI classification is separate from the existing bulk-save safety rules.
  const mapKeyFor = item => {
    const active = Boolean(previewBlob && crop && pageDetectionsPage===pageNumber && item.pageNumber===pageNumber && String(item.number)===String(questionNumber));
    if(savedQuestionNumberSet.has(String(item.number))) return mapQuestionKey(item,activeSolutionCandidates,savedQuestions,draftBlockedNumbers);
    if(active && manualCorrectAnswer===null && keyResolution.conflict) return {state:"review",letter:""};
    if(active && manualCorrectAnswer===null && suggestedAnswer && !numberMismatch) return {state:"ready",letter:suggestedAnswer};
    return mapQuestionKey(item,activeSolutionCandidates,savedQuestions,draftBlockedNumbers,active?{number:String(Number(questionNumber)),alternatives:detectedAlternatives}:null);
  };
  const mapStatuses = new Map(examAnalysis.map(item=>[item,{key:mapKeyFor(item),state:savedQuestionNumberSet.has(String(item.number))?"saved":item.needsReview?"crop":"ready"}]));
  const sequenceCoverage=sequenceReport(examAnalysis,examConfig.evaluation?.expectedQuestions);
  const examHighConfidenceCount=examAnalysis.filter(item=>!item.needsReview&&!savedQuestionNumberSet.has(String(item.number))).length;
  const examReviewCount=examAnalysis.filter(item=>item.needsReview&&!savedQuestionNumberSet.has(String(item.number))).length;
  const unsavedExamReviewCount=examAnalysis.filter(item=>item.needsReview&&!savedQuestionNumberSet.has(String(item.number))).length;
  const unsavedHighConfidenceCount=examAnalysis.filter(item=>!item.needsReview&&!savedQuestionNumberSet.has(String(item.number))).length;
  const filteredExamAnalysis=examAnalysis.filter(item=>examAnalysisFilter==="review"?item.needsReview&&!savedQuestionNumberSet.has(String(item.number)):examAnalysisFilter==="high"?!item.needsReview&&!savedQuestionNumberSet.has(String(item.number)):examAnalysisFilter==="saved"?savedQuestionNumberSet.has(String(item.number)):true);

  // V36.8: one navigation surface for local and visual detections.
  const currentVisualPage = visualPage?.pdf===pdf && visualPage?.page===pageNumber ? visualPage : null;
  const navigationMap = new Map();
  for (const item of examAnalysis) navigationMap.set(`${item.pageNumber}:${item.number}`, item);
  if (pageDetectionsPage===pageNumber) {
    for (const d of pageDetections) {
      const key=`${pageNumber}:${d.number}`;
      if(!navigationMap.has(key) && !suppressFallback({...d,pageNumber},examAnalysis,discardedDetections)) navigationMap.set(key,{...d,pageNumber});
    }
  }
  if (visionEnabled && currentVisualPage) for(const q of currentVisualPage.questions||[]) {
    const key=`${pageNumber}:${q.number}`;
    if(!navigationMap.has(key) && !suppressFallback({pageNumber,number:q.number},examAnalysis,discardedDetections)) navigationMap.set(key,{pageNumber,number:q.number,visualBox:q.box,alternatives:q.options});
  }
  const navigationItems=[...navigationMap.values()].sort((a,b)=>a.pageNumber-b.pageNumber || Number(a.number)-Number(b.number));
  const navigationIndex=navigationItems.findIndex(item=>item.pageNumber===pageNumber && String(item.number)===String(questionNumber));
  const navigationBlocked=addingContinuation||crossPageMode||saving||isDrawing||Boolean(pendingExamJump);
  const selectedVisionStatus=questionVisionStatus?.pdf===pdf && questionVisionStatus?.page===pageNumber && questionVisionStatus?.number===String(questionNumber) && questionVisionStatus?.selection===automaticSelectionRef.current && crop ? questionVisionStatus : null;
  const reviewBusy=visionEnabled && selectedVisionStatus?.state==="busy";
  function navigateQuestion(direction) {
    const target=navigationIndex>=0 ? navigationItems[navigationIndex+direction] : direction>0 ? navigationItems.find(i=>i.pageNumber>=pageNumber) : [...navigationItems].reverse().find(i=>i.pageNumber<=pageNumber);
    if(target) openExamDetection(target,Boolean(target.needsReview || target.visualBox));
  }
  const teacherToolsBusy=examAnalysisRunning||bulkSaveRunning||backupBusy||studentPublishBusy||navigationBlocked||reviewBusy||Boolean(currentVisualKey?.busy);
  function canDiscard(item) {
    return Boolean(item?.needsReview && !savedQuestions.some(q=>Number(q.pageNumber)===Number(item.pageNumber)&&String(Number(q.questionNumber))===String(Number(item.number))));
  }
  function discardDetection(item) {
    if(teacherToolsBusy||!canDiscard(item))return;
    const active=samePageNumber(item,{pageNumber,number:questionNumber})&&Boolean(cropRef.current);
    if(active&&(cropAdjusted||manuallyEditedAlternativesRef.current||manualCorrectAnswer!==null||continuationBlocksRef.current.length)&&!window.confirm("¿Descartar esta detección y perder la selección sin guardar?"))return;
    if(active){++teacherInteractionRef.current;clearCrop();setQuestionNumber("");setPendingExamJump(null);}
    setDiscardedDetections(old=>old.some(q=>sameDetection(q,item))?old:[...old,item]);
    setStatus(`Detección ${item.number} de la página ${item.pageNumber} descartada. Puedes deshacerlo.`);
  }
  function undoDiscard() {
    if(teacherToolsBusy||!discardedDetections.length)return;
    const item=discardedDetections[discardedDetections.length-1];
    setDiscardedDetections(old=>old.slice(0,-1));
    setExamAnalysis(old=>old.some(q=>sameDetection(q,item))?old:[...old,item].sort((a,b)=>a.pageNumber-b.pageNumber||Number(a.number)-Number(b.number)));
    setStatus(`Detección ${item.number} de la página ${item.pageNumber} recuperada.`);
  }
  useEffect(()=>{
    if(professorView!=="cropper"||!pdf)return;
    const handler=event=>{
      if(teacherToolsBusy||interactionMode!=="question"||document.querySelector('[aria-modal="true"]'))return;
      const action=shortcutAction(event);if(!action)return;
      if(action==="previous"||action==="next"){
        if(navigationIndex<0||(action==="previous"?navigationIndex===0:navigationIndex>=navigationItems.length-1))return;
        event.preventDefault();navigateQuestion(action==="previous"?-1:1);
      }else if(action==="undo"&&discardedDetections.length){event.preventDefault();undoDiscard();}
      else if(action==="discard"){
        const matches=cropRef.current?examAnalysis.filter(q=>samePageNumber(q,{pageNumber,number:questionNumber})):[];
        if(matches.length===1&&canDiscard(matches[0])){event.preventDefault();discardDetection(matches[0]);}
      }else if(action==="clear"&&cropRef.current){event.preventDefault();clearCrop();}
      else if(action==="save"&&previewBlob&&!numberMismatch){event.preventDefault();approveAndSave();}
      else if(/^[A-E]$/.test(action)&&cropRef.current){
        const allowed=detectedAlternatives.map(q=>String(q.letter).toUpperCase());
        if(!allowed.includes(action))return;
        event.preventDefault();++teacherInteractionRef.current;setCorrectAnswer(correctAnswer===action?"":action);
      }
    };
    window.addEventListener('keydown',handler);return()=>window.removeEventListener('keydown',handler);
  });
  async function reviewSelectedWithGemini() {
    if(!visionEnabled || navigationBlocked || reviewBusy || !cropRef.current || continuationBlocksRef.current.length || examAnalysisRunning || pageDetectionsPage!==pageNumber) return;
    const matches=pageDetections.filter(d=>String(d.number)===String(questionNumber));
    if(matches.length>1){setStatus("Numeración ambigua; revisa manualmente.");return;}
    if((cropAdjusted || manuallyEditedAlternativesRef.current || manualCorrectAnswer!==null) && !window.confirm("¿Revisar esta pregunta con Gemini? Si hay una propuesta visual válida, podrá sustituir los ajustes actuales del recorte y las alternativas. Las preguntas ya guardadas no cambian."))return;
    const rectangle=cropRef.current, selection=++automaticSelectionRef.current, interaction=teacherInteractionRef.current;
    const number=String(questionNumber);
    const report=(state,detail="")=>setQuestionVisionStatus({pdf,page:pageNumber,number,selection,state,detail});
    const sameSelection=()=>selection===automaticSelectionRef.current && currentPdfRef.current===pdf && visiblePageRef.current===pageNumber;
    const stillCurrent=()=>sameSelection() && interaction===teacherInteractionRef.current && cropRef.current===rectangle && visionEnabledRef.current && !crossPageModeRef.current && !addingContinuationRef.current && !cropInteractionRef.current && !continuationBlocksRef.current.length;
    report("busy");setStatus(`Revisando con Gemini · pregunta ${number}…`);
    try{
      const result=await getVisionPage(pdf,pageNumber,readPortalSession());
      if(!stillCurrent()){if(sameSelection())report("preserved");return;}
      const q=result.questions?.find(v=>String(Number(v.number))===String(Number(number)));
      const improved=q ? visualDetection(q) : null;
      if(!improved?.crop || improved.source!=="gemini"){if(improved?.visualAlternatives) setDetectedAlternatives(withLocalEvidence(improved.visualAlternatives,extractAlternativesInsideCrop(pageTextItems,rectangle)));report(q?"checked":"no-match");setStatus("No hay una propuesta visual mejor validada. Se conserva la selección actual.");return;}
      const nextRectangle={...improved.crop};
      const nextBlob=await createCropBlob(nextRectangle);
      if(!stillCurrent()){if(sameSelection())report("preserved");return;}
      if(!nextBlob){report("error","No se pudo preparar la vista previa");return;}
      cropRef.current=nextRectangle;suggestedCropRef.current={...nextRectangle};
      setCrop(nextRectangle);setDetectedAlternatives(improved.alternatives);manuallyEditedAlternativesRef.current=false;setHasSuggestedCrop(true);setCropAdjusted(false);
      redrawOverlay(nextRectangle);replacePreview(nextBlob);report("applied");
      setStatus(`Pregunta ${number}: revisión visual aplicada. Comprueba los límites antes de guardar.`);
    }catch(error){if(sameSelection()){report(stillCurrent()?"error":"preserved",error.message||"Gemini no disponible");if(stillCurrent())setStatus("No se pudo revisar con Gemini. Se conserva la selección actual.");}}
  }

  const answeredKeyCount = savedQuestions.filter(
    (question) => /^[A-E]$/.test(String(question.correctAnswer || ""))
  ).length;

  const pendingKeyCount =
    savedQuestions.length - answeredKeyCount;

  const filteredAnswerKeyQuestions = savedQuestions.filter(
    (question) => {
      const answered = /^[A-E]$/.test(
        String(question.correctAnswer || "")
      );

      if (answerKeyFilter === "pending") {
        return !answered;
      }

      if (answerKeyFilter === "answered") {
        return answered;
      }

      return true;
    }
  );

  const detectedUnsavedCount = new Set(examAnalysis.map(q=>questionId(q.number)).filter(n=>n&&!savedQuestions.some(q=>questionId(q.questionNumber)===n))).size;

  const configuredQuestionCount = questionId(examConfig.evaluation?.expectedQuestions);
  const savedCoverage = sequenceReport(savedQuestions.map(q=>({number:q.questionNumber})),configuredQuestionCount);
  const configuredMissingCount = configuredQuestionCount ? savedCoverage.missing.length : 0;
  const savedSequenceConflict = savedCoverage.duplicates.length>0 || (configuredQuestionCount>0 && savedCoverage.outOfRange.length>0);
  const missingSavedQuestionCount = Math.max(
    0,
    detectedUnsavedCount,
    configuredMissingCount
  );

  const publication = partialPublication(savedQuestions, examAnalysis);
  const examReadyForStudents = publication.ready && !examAnalysisRunning && !bulkSaveRunning;


  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <img
            className="schoolLogo"
            src="/logo-copacabana.png"
            alt="Logo del Colegio Nuestra Señora de Copacabana"
          />
          <div>
            <strong>Colegio Nuestra Señora de Copacabana</strong>
            <span>Colegio · Academia</span>
          </div>
        </div>
        <div className="topbarProfessorActions">
          <button
            type="button"
            className="mobileSidebarButton"
            aria-label="Abrir menú del profesor"
            aria-expanded={mobileSidebarOpen}
            aria-controls="teacher-navigation"
            onClick={() =>
              setMobileSidebarOpen((open) => !open)
            }
          >
            <span aria-hidden="true">☰</span>
            <span className="mobileMenuText">Menú</span>
          </button>

          <button
            className="backButton"
            onClick={() => {
              sessionStorage.removeItem(PORTAL_SESSION_KEY);
              window.location.assign("?modo=portal");
            }}
          >
            ⌂
            <span className="logoutLong">Cerrar sesión</span>
            <span className="logoutShort">Salir</span>
          </button>
        </div>
      </header>

      <div className="layout">
        <aside
          id="teacher-navigation"
          className={`sidebar ${
            mobileSidebarOpen ? "mobileOpen" : ""
          }`}
        >
          <div className="sidebarTitleRow">
            <h3>Panel del profesor</h3>
            <button
              type="button"
              className="sidebarCloseButton"
              aria-label="Cerrar menú"
              onClick={() => setMobileSidebarOpen(false)}
            >
              ✕
            </button>
          </div>
          <button>⌂ Dashboard</button>
          <button
            className={
              ["courses", "courseDetail"].includes(professorView)
                ? "active"
                : ""
            }
            onClick={() => {
              setSelectedTeacherCourse(null);
              setProfessorView("courses");
              setMobileSidebarOpen(false);
            }}
          >
            ▤ Mis cursos
          </button>
          <button>▣ Materiales</button>
          <button>▥ Exámenes</button>
          <button
            className={professorView === "cropper" ? "active" : ""}
            onClick={() => {
              setProfessorView("cropper");
              setMobileSidebarOpen(false);
            }}
          >
            ✂ Recortar PDF
          </button>
          <button>✓ Tareas</button>
          <button>♙ Alumnos</button>
          <button
            className={
              professorView === "results"
                ? "active"
                : ""
            }
            onClick={() => {
              setProfessorView("results");
              setMobileSidebarOpen(false);
            }}
          >
            ☑ Resultados
          </button>
          <div className="motto">
            <div>◉</div>
            <p>Disciplina, estudio y superación</p>
          </div>
        </aside>

        <button
          type="button"
          className={`sidebarBackdrop ${
            mobileSidebarOpen ? "visible" : ""
          }`}
          aria-label="Cerrar menú del profesor"
          tabIndex={mobileSidebarOpen ? 0 : -1}
          onClick={() => setMobileSidebarOpen(false)}
        />

        <main
          className={`content ${
            professorView === "courses"
              ? "teacherCoursesMode"
              : professorView === "courseDetail"
                ? "teacherCourseDetailMode"
                : professorView === "results"
                  ? "teacherResultsMode"
                  : ""
          }`}
        >
          <section className="teacherCoursesView">
            <div className="teacherCoursesHeading">
              <div>
                <p className="eyebrow">Docencia</p>
                <h1>Mis cursos</h1>
                <p>
                  Aquí aparecen únicamente los cursos y salones
                  asignados por administración.
                </p>
              </div>

              <button
                className="teacherCoursesRefresh"
                type="button"
                onClick={loadTeacherCourses}
                disabled={teacherCoursesLoading}
              >
                {teacherCoursesLoading
                  ? "Actualizando…"
                  : "Actualizar"}
              </button>
            </div>

            {teacherCoursesError ? (
              <div className="teacherCoursesError">
                <strong>No se pudieron cargar tus cursos</strong>
                <span>{teacherCoursesError}</span>
              </div>
            ) : teacherCoursesLoading ? (
              <div className="teacherCoursesEmpty">
                <strong>Cargando tus cursos…</strong>
                <span>
                  Consultando las asignaciones del colegio.
                </span>
              </div>
            ) : teacherCourses.length === 0 ? (
              <div className="teacherCoursesEmpty">
                <strong>Aún no tienes cursos asignados</strong>
                <span>
                  Cuando el administrador te asigne un curso y
                  un salón, aparecerá automáticamente aquí.
                </span>
              </div>
            ) : (
              <>
                <div className="teacherCoursesSummary">
                  <strong>{teacherCourses.length}</strong>
                  <span>
                    {teacherCourses.length === 1
                      ? "asignación activa"
                      : "asignaciones activas"}
                  </span>
                </div>

                <div className="teacherCoursesGrid">
                  {teacherCourses.map((course) => {
                    const initials = String(course.cursoNombre || "CU")
                      .replace(/[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ ]/g, "")
                      .split(/\s+/)
                      .filter(Boolean)
                      .slice(0, 2)
                      .map((word) => word[0])
                      .join("")
                      .toUpperCase();

                    return (
                      <article
                        className="teacherCourseCard"
                        key={course.idAsignacion}
                        role="button"
                        tabIndex={0}
                        onClick={() => openTeacherCourse(course)}
                        onKeyDown={(event) => {
                          if (
                            event.key === "Enter" ||
                            event.key === " "
                          ) {
                            event.preventDefault();
                            openTeacherCourse(course);
                          }
                        }}
                      >
                        <div
                          className="teacherCourseGlyph"
                          aria-hidden="true"
                        >
                          {initials || "CU"}
                        </div>

                        <div className="teacherCourseInfo">
                          <p>{course.cursoArea}</p>
                          <h2>{course.cursoNombre}</h2>
                          <span>{course.grupoEtiqueta}</span>
                        </div>

                        <div className="teacherCourseMeta">
                          <div className="teacherCourseState">
                            Activo
                          </div>
                          <span className="teacherCourseOpen">
                            Abrir →
                          </span>
                        </div>
                      </article>
                    );
                  })}
                </div>

                <div className="teacherCoursesNote">
                  Materiales, tareas y exámenes se mantendrán
                  separados para no sobrecargar esta pantalla.
                </div>
              </>
            )}
          </section>

          <section className="teacherCourseDetailView">
            {selectedTeacherCourse ? (
              <>
                <button
                  type="button"
                  className="teacherCourseBack"
                  onClick={backToTeacherCourses}
                >
                  ← Mis cursos
                </button>

                <div className="teacherCourseDetailHero">
                  <div>
                    <p className="eyebrow">
                      {selectedTeacherCourse.cursoArea}
                    </p>
                    <h1>
                      {selectedTeacherCourse.cursoNombre}
                    </h1>
                    <div className="teacherCourseDetailGroup">
                      {selectedTeacherCourse.grupoEtiqueta}
                    </div>
                  </div>

                  <div className="teacherCourseDetailStatus">
                    <span>Asignación activa</span>
                    <strong>
                      {selectedTeacherCourse.idAsignacion}
                    </strong>
                  </div>
                </div>

                <div className="teacherCourseModules">
                  <article className="teacherCourseModuleCard">
                    <div className="teacherCourseModuleIcon">
                      ▣
                    </div>
                    <div>
                      <p>Recursos del curso</p>
                      <h2>Materiales</h2>
                      <span>
                        Publica documentos, fichas y recursos
                        para este salón.
                      </span>
                    </div>
                    <div className="teacherCourseModuleFooter">
                      <span>Sin publicaciones</span>
                      <button type="button" disabled>
                        Próximamente
                      </button>
                    </div>
                  </article>

                  <article className="teacherCourseModuleCard">
                    <div className="teacherCourseModuleIcon">
                      ✓
                    </div>
                    <div>
                      <p>Actividades</p>
                      <h2>Tareas</h2>
                      <span>
                        Crea actividades y trabajos únicamente
                        para este grupo.
                      </span>
                    </div>
                    <div className="teacherCourseModuleFooter">
                      <span>Sin tareas</span>
                      <button type="button" disabled>
                        Próximamente
                      </button>
                    </div>
                  </article>

                  <article className="teacherCourseModuleCard featured">
                    <div className="teacherCourseModuleIcon">
                      ▥
                    </div>
                    <div>
                      <p>Evaluaciones</p>
                      <h2>Exámenes</h2>
                      <span>
                        Los exámenes creados desde aquí quedarán
                        vinculados automáticamente a este curso
                        y salón.
                      </span>
                    </div>
                    <div className="teacherCourseModuleFooter">
                      <span>
                        Crear para {selectedTeacherCourse.grupoEtiqueta}
                      </span>
                      <button
                        type="button"
                        className="teacherCourseModulePrimary"
                        onClick={() =>
                          prepareExamForCourse(selectedTeacherCourse)
                        }
                      >
                        Preparar examen →
                      </button>
                    </div>
                  </article>
                </div>

                <div className="teacherCourseContextNote">
                  <strong>Destino automático</strong>
                  <span>
                    Todo lo que se cree dentro de este espacio
                    pertenecerá a{" "}
                    {selectedTeacherCourse.cursoNombre} ·{" "}
                    {selectedTeacherCourse.grupoEtiqueta}.
                    No tendrás que volver a escoger curso ni salón.
                  </span>
                </div>
              </>
            ) : (
              <div className="teacherCoursesEmpty">
                <strong>No hay un curso seleccionado</strong>
                <span>
                  Vuelve a Mis cursos y abre una asignación.
                </span>
              </div>
            )}
          </section>

          <section className="teacherResultsView">
            <div className="teacherResultsHeading">
              <div>
                <p className="eyebrow">Evaluaciones</p>
                <h1>Resultados</h1>
                <p>
                  Entregas recibidas automáticamente de tus alumnos.
                </p>
              </div>

              <button
                type="button"
                className="teacherCoursesRefresh"
                onClick={loadTeacherResults}
                disabled={teacherResultsLoading}
              >
                {teacherResultsLoading
                  ? "Actualizando…"
                  : "Actualizar"}
              </button>
            </div>

            {teacherResultsError ? (
              <div className="teacherCoursesError">
                <strong>
                  No se pudieron cargar los resultados
                </strong>
                <span>
                  {teacherResultsError}
                </span>
              </div>
            ) : teacherResultsLoading ? (
              <div className="teacherCoursesEmpty">
                <strong>
                  Cargando resultados…
                </strong>
                <span>
                  Consultando las entregas de tus alumnos.
                </span>
              </div>
            ) : (
              <>
                <p className="muted" style={{marginBottom:8}}>Indicadores de las entregas que coinciden con los filtros.</p>
                <div className="teacherResultsSummary">
                  <article>
                    <span>Entregas</span>
                    <strong>
                      {teacherResultsSummary.total || 0}
                    </strong>
                  </article>

                  <article>
                    <span>Exámenes</span>
                    <strong>
                      {teacherResultsSummary.examenes || 0}
                    </strong>
                  </article>

                  <article>
                    <span>Promedio</span>
                    <strong>
                      {teacherResultsSummary.promedioNota === null ? "—" : teacherResultsSummary.promedioNota.toFixed(2)}
                    </strong>
                    <small>sobre 20</small>
                  </article>

                  <article>
                    <span>Rendimiento</span>
                    <strong>
                      {teacherResultsSummary.promedioPorcentaje === null ? "—" : `${teacherResultsSummary.promedioPorcentaje.toFixed(1)}%`}
                    </strong>
                  </article>
                </div>

                {teacherResults.length > 0 && (
                  <div className="teacherResultsToolbar">
                    <label className="teacherResultsSearch">
                      <span>Buscar alumno</span>
                      <input
                        type="search"
                        value={teacherResultsSearch}
                        onChange={(event) =>
                          setTeacherResultsSearch(
                            event.target.value
                          )
                        }
                        placeholder="Nombre o DNI"
                      />
                    </label>

                    <label>
                      <span>Curso</span>
                      <select
                        value={teacherResultsCourseFilter}
                        onChange={(event) => {
                          setTeacherResultsCourseFilter(
                            event.target.value
                          );
                          setTeacherResultsExamFilter("");
                        }}
                      >
                        <option value="">
                          Todos los cursos
                        </option>

                        {teacherResultCourseOptions.map(
                          ([id, name]) => (
                            <option
                              key={id}
                              value={id}
                            >
                              {name}
                            </option>
                          )
                        )}
                      </select>
                    </label>

                    <label>
                      <span>Examen</span>
                      <select
                        value={teacherResultsExamFilter}
                        onChange={(event) =>
                          setTeacherResultsExamFilter(
                            event.target.value
                          )
                        }
                      >
                        <option value="">
                          Todos los exámenes
                        </option>

                        {teacherResultExamOptions.map(
                          ([id, title]) => (
                            <option
                              key={id}
                              value={id}
                            >
                              {title}
                            </option>
                          )
                        )}
                      </select>
                    </label>

                    <div className="teacherResultsCount">
                      <strong>
                        {filteredTeacherResults.length}
                      </strong>
                      <span>
                        de {teacherResults.length} entregas
                      </span>
                    </div>
                  </div>
                )}

                {teacherResults.length === 0 ? (
                  <div className="teacherCoursesEmpty">
                    <strong>
                      Todavía no hay entregas
                    </strong>
                    <span>
                      Cuando un alumno finalice un examen,
                      su resultado aparecerá aquí automáticamente.
                    </span>
                  </div>
                ) : filteredTeacherResults.length === 0 ? (
                  <div className="teacherCoursesEmpty">
                    <strong>
                      No hay resultados con esos filtros
                    </strong>
                    <span>
                      Cambia la búsqueda, el curso o el examen.
                    </span>
                  </div>
                ) : (
                  <div className="teacherResultsTableWrap">
                    <table className="teacherResultsTable">
                      <thead>
                        <tr>
                          <th>Alumno</th>
                          <th>Examen</th>
                          <th>Curso / salón</th>
                          <th>Resultado</th>
                          <th>Nota</th>
                          <th>Entrega</th>
                          <th></th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredTeacherResults.map((result) => (
                          <tr key={result.id}>
                            <td>
                              <strong>
                                {result.alumnoNombre}
                              </strong>
                              <span>
                                DNI {result.dni}
                              </span>
                            </td>
                            <td>
                              <strong>
                                {result.examenTitulo}
                              </strong>
                              <span>
                                {result.idExamen}
                              </span>
                            </td>
                            <td>
                              <strong>
                                {result.cursoNombre}
                              </strong>
                              <span>
                                {result.grupoEtiqueta}
                              </span>
                            </td>
                            <td>
                              <strong>
                                {result.correctas}/{result.total}
                              </strong>
                              <span>
                                {Number(
                                  result.porcentaje || 0
                                ).toFixed(1)}%
                              </span>
                            </td>
                            <td>
                              <div className="teacherResultGrade">
                                {Number(
                                  result.nota20 || 0
                                ).toFixed(2)}
                              </div>
                            </td>
                            <td>
                              <strong>
                                {result.entrega
                                  ? new Date(
                                      result.entrega
                                    ).toLocaleDateString(
                                      "es-PE"
                                    )
                                  : "—"}
                              </strong>
                              <span>
                                {result.entrega
                                  ? new Date(
                                      result.entrega
                                    ).toLocaleTimeString(
                                      "es-PE",
                                      {
                                        hour: "2-digit",
                                        minute: "2-digit"
                                      }
                                    )
                                  : ""}
                              </span>
                            </td>
                            <td>
                              <button
                                type="button"
                                className="teacherResultDetailButton"
                                onClick={() =>
                                  openTeacherResultDetail(result)
                                }
                              >
                                Ver detalle
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {selectedTeacherResult && (
                  <div
                    className="teacherResultModalBackdrop"
                    onMouseDown={(event) => {
                      if (
                        event.target === event.currentTarget
                      ) {
                        closeTeacherResultDetail();
                      }
                    }}
                  >
                    <div
                      className="teacherResultModal"
                      role="dialog"
                      aria-modal="true"
                      aria-label="Detalle del resultado"
                    >
                      <div className="teacherResultModalHeader">
                        <div>
                          <p className="eyebrow">
                            Detalle de entrega
                          </p>
                          <h2>
                            {selectedTeacherResult.alumnoNombre}
                          </h2>
                          <span>
                            {selectedTeacherResult.examenTitulo} ·{" "}
                            {selectedTeacherResult.cursoNombre} ·{" "}
                            {selectedTeacherResult.grupoEtiqueta}
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={closeTeacherResultDetail}
                        >
                          ✕ Cerrar
                        </button>
                      </div>

                      {teacherResultDetailLoading ? (
                        <div className="teacherResultModalState">
                          <strong>
                            Cargando detalle…
                          </strong>
                        </div>
                      ) : teacherResultDetailError ? (
                        <div className="teacherResultModalError">
                          <strong>
                            No se pudo abrir la entrega
                          </strong>
                          <span>
                            {teacherResultDetailError}
                          </span>
                        </div>
                      ) : teacherResultDetail ? (
                        <>
                          <div className="teacherResultDetailSummary">
                            <article>
                              <span>Correctas</span>
                              <strong>
                                {teacherResultDetail.correctas}
                              </strong>
                            </article>

                            <article>
                              <span>Incorrectas</span>
                              <strong>
                                {teacherResultDetail.incorrectas}
                              </strong>
                            </article>

                            <article>
                              <span>En blanco</span>
                              <strong>
                                {teacherResultDetail.sinResponder}
                              </strong>
                            </article>

                            <article>
                              <span>Nota</span>
                              <strong>
                                {Number(
                                  teacherResultDetail.nota20 || 0
                                ).toFixed(2)}
                              </strong>
                              <small>/20</small>
                            </article>
                          </div>

                          <div className="teacherResultAnswers">
                            {teacherResultDetail.preguntas.map(
                              (question) => (
                                <article
                                  key={question.position}
                                  className={`teacherResultAnswer ${
                                    question.status
                                  }`}
                                >
                                  <div>
                                    <span>
                                      Pregunta {question.position}
                                    </span>
                                    <strong>
                                      {question.status === "correct"
                                        ? "Correcta"
                                        : question.status === "wrong"
                                          ? "Incorrecta"
                                          : "Sin responder"}
                                    </strong>
                                  </div>

                                  <div className="teacherResultAnswerValues">
                                    <span>
                                      Marcó
                                      <b>
                                        {question.answer || "—"}
                                      </b>
                                    </span>
                                    <span>
                                      Correcta
                                      <b>
                                        {question.correct}
                                      </b>
                                    </span>
                                  </div>
                                </article>
                              )
                            )}
                          </div>
                        </>
                      ) : null}
                    </div>
                  </div>
                )}

                <div className="teacherCoursesNote">
                  La nota se calcula sobre 20 usando la clave privada
                  guardada al publicar el examen. La clave no se envía
                  al navegador del alumno.
                </div>
              </>
            )}
          </section>

          <section className="titleBlock">
            <p className="eyebrow">Herramienta principal</p>
            <h1>Separar preguntas de <span>PDF</span></h1>
            <p>
              Guarda preguntas independientes o lecturas de una o varias páginas.
            </p>
          </section>

          {!pdf ? (
            <section className="uploadCard">
              <div className="uploadIcon">✂</div>
              <h2>Selecciona un examen PDF</h2>
              <p>
                Todo el procesamiento y almacenamiento de esta versión ocurre dentro de tu navegador.
              </p>
              <div className="uploadPrimaryActions">
                <label className="primaryButton">
                  Elegir PDF
                  <input type="file" accept="application/pdf" onChange={handlePdf} hidden />
                </label>

                <label className="backupImportButton">
                  ↑ Importar respaldo
                  <input
                    type="file"
                    accept=".copacabana,application/json,application/gzip,application/octet-stream"
                    onChange={importExamBackup}
                    hidden
                  />
                </label>
              </div>

              {backupBusy && (
                <div className="backupInlineProgress">
                  <span>
                    {backupAction === "import"
                      ? "Importando respaldo"
                      : "Preparando respaldo"}
                  </span>
                  {backupProgress.total > 0 && (
                    <b>
                      {backupProgress.current}/{backupProgress.total}
                    </b>
                  )}
                </div>
              )}

              {importedBackupInfo && (
                <div className="importedBackupCard">
                  <strong>✓ Respaldo restaurado</strong>
                  <span>{importedBackupInfo.pdfName}</span>
                  <p>
                    {importedBackupInfo.questions} pregunta(s) · {importedBackupInfo.lectures} lectura(s) · {importedBackupInfo.answered} clave(s)
                  </p>
                  <small>
                    Carga el PDF original con ese mismo nombre para seguir editando los recortes.
                  </small>
                </div>
              )}

              <div className="status">{status}</div>
            </section>
          ) : (
            <>
              <section className="toolbar teacherPdfToolbar">
                <div>
                  <strong>{fileName}</strong>
                  <div className="teacherToolbarMetaRow">
                    <div className="teacherPageNav" aria-label="Navegación entre páginas">
                      <span>
                        Página <select className="teacherPageSelect" aria-label="Ir a página del PDF" value={pageNumber} disabled={navigationBlocked || examAnalysisRunning || bulkSaveRunning || savingContext || continuationBlocks.length>0} onChange={e=>{const target=Number(e.target.value); if(target!==pageNumber && (!cropRef.current || window.confirm("¿Cambiar de página? Se perderá la selección sin guardar."))){++automaticSelectionRef.current; ++teacherInteractionRef.current; setPageNumber(target);}}}>{Array.from({length:pdf.numPages},(_,i)=><option key={i+1} value={i+1}>{i+1}</option>)}</select> de {pdf.numPages}
                      </span>
                    </div>
                    <span>{savedQuestions.length} pregunta(s) · {savedContexts.length} lectura(s)</span>
                    <button type="button" className="examMapToggle" onClick={()=>{setStudentPublishPanelOpen(true);if(!teacherCourses.length)loadTeacherCourses();requestAnimationFrame(()=>document.querySelector('.simplePublishPanel')?.scrollIntoView({block:'start'}));}}>{examTarget?`${examTarget.cursoNombre} · ${examTarget.grupoEtiqueta}`:"Elegir curso y salón"}</button>
                  </div>
                </div>
                <div className="toolbarActions">
                  {examAnalysisRunning ? (
                    <button
                      className="analysisStopButton"
                      onClick={stopWholeExamAnalysis}
                    >
                      ■ Detener análisis
                    </button>
                  ) : (
                    <button
                      className="analysisButton"
                      onClick={analyzeWholeExam}
                    >
                      ◎ Analizar examen completo
                    </button>
                  )}
                  <button
                    className="backupExportButton"
                    onClick={exportExamBackup}
                    disabled={
                      backupBusy ||
                      (savedQuestions.length === 0 && savedContexts.length === 0)
                    }
                    title="Crear un archivo portátil con preguntas, lecturas, recortes y clave"
                  >
                    {backupBusy && backupAction === "export"
                      ? `Respaldando ${backupProgress.current}/${backupProgress.total}`
                      : "↓ Respaldar examen"}
                  </button>

                  <label className="backupImportToolbar">
                    ↑ Importar
                    <input
                      type="file"
                      accept=".copacabana,application/json,application/gzip,application/octet-stream"
                      onChange={importExamBackup}
                      hidden
                    />
                  </label>

                  <label className="secondaryButton">
                    Cambiar PDF
                    <input type="file" accept="application/pdf" onChange={handlePdf} hidden />
                  </label>
                </div>
              </section>

              <section className="solutionAnalysis" style={{padding:"12px 16px"}}>
                <label><input type="checkbox" checked={visionEnabled} onChange={e=>{++teacherInteractionRef.current; visionEnabledRef.current=e.target.checked; setVisionEnabled(e.target.checked);}} /> Usar Gemini para revisar páginas difíciles y solucionarios</label>
                {visionEnabled && <p><label><input type="checkbox" checked={visionFull} onChange={e=>setVisionFull(e.target.checked)} disabled={examAnalysisRunning}/> Revisar también páginas de confianza alta al analizar el examen completo (más solicitudes)</label></p>}
                <p className="teacherPrivacyNotice">Las páginas necesarias se envían a Gemini. Usa material autorizado y sin datos personales.</p>
              </section>
              <SolutionAnalysis visionEnabled={visionEnabled} session={readPortalSession()} key={fileName} pdf={pdf} fileName={fileName} pdfjs={pdfjsLib} groupLines={groupTextItemsIntoLines} savedQuestions={savedQuestions} examAnalysis={examAnalysis} visionFull={visionFull} selectedDraft={previewBlob && crop ? {number:String(Number(questionNumber)),alternatives:detectedAlternatives,conflict:keyResolution.conflict,visualKey:keyResolution.conflict?"":currentVisualKey?.letter}:null} onCandidates={(candidates,source) => setSolutionReport(candidates ? {pdf, candidates,source} : null)} onApply={async (candidates, ambiguousNumbers) => {
                const changed = await applySolutionKeys(fileName, candidates, ambiguousNumbers);
                const byId = new Map(changed.map(item => [item.id, item.correctAnswer]));
                setSavedQuestions(current => current.map(q => byId.has(q.id) ? {...q, correctAnswer: byId.get(q.id)} : q));
                return changed.length;
              }} />

              {(examAnalysisOpen || examAnalysisRunning || examAnalysis.length > 0 || discardedDetections.length > 0) && (
                <section className="examMapPanel">
                  <div className="examMapHeader">
                    <div>
                      {SHOW_DIAGNOSTICS && <p className="eyebrow">Análisis local del PDF</p>}
                      <h2>Mapa del examen</h2>
                      <span>
                        {examAnalysis.length} pregunta(s) · {examHighConfidenceCount} confianza alta · {examReviewCount} para revisar
                      </span>
                      {!examAnalysisRunning && examAnalysis.length>0 && SHOW_DIAGNOSTICS && <p className="muted" role="status">Secuencia: {sequenceCoverage.unique}/{sequenceCoverage.expected} · Faltantes: {sequenceCoverage.missing.join(", ")||"ninguna"} · Duplicadas: {sequenceCoverage.duplicates.join(", ")||"ninguna"}</p>}
                      {!examAnalysisRunning && sequenceCoverage.configured && (sequenceCoverage.missing.length>0||sequenceCoverage.outOfRange.length>0) && <div className="examModelMismatch"><small>Modelo: {sequenceCoverage.expected} preguntas · detectadas: {sequenceCoverage.unique}.</small><button type="button" className="examMapToggle" onClick={()=>{setExamConfigPanelOpen(true);requestAnimationFrame(()=>document.querySelector('.evaluationTemplates')?.scrollIntoView({block:'center'}));}}>Ajustar modelo</button></div>}
                    </div>
                    <div className="examMapHeaderActions">
                      {discardedDetections.length>0 && <button type="button" className="examMapToggle" disabled={teacherToolsBusy} onClick={undoDiscard}>↶ Deshacer ({discardedDetections.length})</button>}
                      {SHOW_DIAGNOSTICS && <span className="freeBadge">100% navegador</span>}

                      {examAnalysis.length > 0 && (
                        <button
                          className={
                            unsavedHighConfidenceCount > 0
                              ? "bulkSaveButton ready"
                              : "bulkSaveButton"
                          }
                          onClick={saveRemainingHighConfidenceQuestions}
                          disabled={
                            bulkSaveRunning || examAnalysisRunning ||
                            unsavedHighConfidenceCount === 0
                          }
                          title={
                            "Guardar automáticamente las preguntas restantes de confianza alta; las dudosas quedan pendientes"
                          }
                        >
                          {bulkSaveRunning
                            ? `Guardando ${bulkSaveProgress.current}/${bulkSaveProgress.total}`
                            : unsavedHighConfidenceCount > 0
                              ? `✓ Guardar alta (${unsavedHighConfidenceCount})`
                              : unsavedExamReviewCount > 0 ? `Pendientes (${unsavedExamReviewCount})` : "✓ Todo guardado"}
                        </button>
                      )}

                      <button
                        className="examMapToggle"
                        onClick={() => setExamAnalysisOpen((value) => !value)}
                      >
                        {examAnalysisOpen ? "Ocultar" : "Mostrar"}
                      </button>
                    </div>
                  </div>

                  {bulkSaveRunning && (
                    <div className="bulkSaveProgressWrap">
                      <div className="analysisProgressText">
                        <span>
                          Guardando pregunta {bulkSaveProgress.question || "…"} · {bulkSaveProgress.current} de {bulkSaveProgress.total}
                        </span>
                        <b>
                          {bulkSaveProgress.total
                            ? Math.round(
                                (bulkSaveProgress.current /
                                  bulkSaveProgress.total) *
                                  100
                              )
                            : 0}%
                        </b>
                      </div>
                      <div className="analysisProgressTrack">
                        <span
                          style={{
                            width: `${
                              bulkSaveProgress.total
                                ? (bulkSaveProgress.current /
                                    bulkSaveProgress.total) *
                                  100
                                : 0
                            }%`
                          }}
                        />
                      </div>
                    </div>
                  )}

                  {examAnalysisRunning && (
                    <div className="analysisProgressWrap">
                      <div className="analysisProgressText">
                        <span>
                          Analizando página {examAnalysisProgress.current} de {examAnalysisProgress.total}
                        </span>
                        <b>
                          {examAnalysisProgress.total
                            ? Math.round(
                                (examAnalysisProgress.current /
                                  examAnalysisProgress.total) *
                                  100
                              )
                            : 0}%
                        </b>
                      </div>
                      <div className="analysisProgressTrack">
                        <span
                          style={{
                            width: `${
                              examAnalysisProgress.total
                                ? (examAnalysisProgress.current /
                                    examAnalysisProgress.total) *
                                  100
                                : 0
                            }%`
                          }}
                        />
                      </div>
                    </div>
                  )}

                  {examAnalysisOpen && (
                    <>
                      {activeSolutionCandidates && <p className="examKeyLegend">Claves sugeridas por el solucionario; se confirman al guardar. Las claves dudosas quedan para revisar.</p>}
                      {SHOW_DIAGNOSTICS && <p className="muted teacherShortcutHint">Atajos: ← / → pregunta · A–E clave · Ctrl + Enter guardar · Supr descartar · Ctrl + Z deshacer descarte · Esc limpiar. Descarte habilitado al terminar el análisis.</p>}
                      <div className="examMapFilters">
                        {[
                          ["all", "Todas"],
                          ["review", `Revisar (${examReviewCount})`],
                          ["high", `Alta (${examHighConfidenceCount})`],
                          ["saved", `Guardadas (${savedQuestions.length})`]
                        ].map(([id, label]) => (
                          <button
                            key={id}
                            className={
                              examAnalysisFilter === id
                                ? "examFilter active"
                                : "examFilter"
                            }
                            onClick={() => setExamAnalysisFilter(id)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      {examAnalysis.length > 0 ? (
                        <div className="examMapList">
                          {filteredExamAnalysis.map((item, index) => {
                            const isSaved = savedQuestionNumberSet.has(
                              String(item.number)
                            );
                            const {key:mapKey,state:mapState}=mapStatuses.get(item);

                            return (
                              <div className="examMapCardWrap" key={`${item.pageNumber}-${item.number}-${index}`}>
                              <button type="button"
                                className={
                                  ["crop","key"].includes(mapState)
                                    ? "examMapItem review"
                                    : "examMapItem high"
                                }
                                onClick={() => openExamDetection(item)}
                              >
                                <span className="examPageBadge">
                                  Pág. {item.pageNumber}
                                </span>
                                <span className="examQuestionBadge">
                                  {item.number}
                                </span>
                                <span className="examMapInfo">
                                  <b>Pregunta {item.number}</b>
                                  <small>
                                    {item.detectedLetters?.length
                                      ? item.detectedLetters.join(", ")
                                      : "sin opciones"}
                                    {item.missingLetters?.length
                                      ? ` · faltan ${item.missingLetters.join(", ")}`
                                      : ""}
                                    {SHOW_DIAGNOSTICS && (item.source === "ocr" ? " · OCR" : item.source === "gemini" ? " · Gemini" : "")}{SHOW_DIAGNOSTICS && (item.visualComparison === "conflict" ? " · límites en conflicto" : item.visualComparison === "different" ? " · límites distintos" : "")}
                                  </small>
                                </span>
                                {!isSaved && <span
                                  className={
                                    ["crop","key"].includes(mapState)
                                      ? "examConfidence review"
                                      : "examConfidence high"
                                  }
                                >
                                  {visionEnabled && ((pendingExamJump?.forceVision && pendingExamJump.pageNumber===item.pageNumber && String(pendingExamJump.number)===String(item.number)) || ((reviewBusy || currentVisualKey?.busy) && pageNumber===item.pageNumber && String(questionNumber)===String(item.number))) ? "Revisando con Gemini…" : (mapState==="crop"?"Revisar":"Alta")}
                                </span>}
                                {mapKey?.letter ? <span className={`examKeyBadge ${mapKey.state==="saved"?"stored":"suggested"}`} title={mapKey.state==="saved"?"Clave guardada":"Clave sugerida por el solucionario; se confirma al guardar"}>Clave: {mapKey.letter}</span> : activeSolutionCandidates && <span className="examKeyPending">Clave: {mapKey?.state==="review"?"revisar":"—"}</span>}
                                {isSaved && (
                                  <span className="examSavedBadge">✓ Guardada</span>
                                )}
                                <span className="detectedArrow">→</span>
                              </button>
                              {canDiscard(item) && <button type="button" className="examDiscardButton" disabled={teacherToolsBusy} aria-label={`Descartar detección ${item.number} de página ${item.pageNumber}`} title="Descartar detección falsa (no elimina preguntas guardadas)" onClick={()=>discardDetection(item)}>×</button>}
                              </div>
                            );
                          })}
                        </div>
                      ) : examAnalysisRunning ? (
                        <div className="examMapEmpty">
                          Buscando preguntas en todas las páginas...
                        </div>
                      ) : discardedDetections.length ? (
                        <div className="examMapEmpty">No quedan detecciones visibles. Puedes recuperar las descartadas con Deshacer.</div>
                      ) : (
                        <div className="examMapEmpty">
                          Pulsa “Analizar examen completo” para crear el mapa de preguntas.
                        </div>
                      )}

                      {bulkSaveFailed.length > 0 && (
                        <div className="bulkSaveWarning">
                          <strong>
                            {bulkSaveFailed.length} pregunta(s) no se guardaron automáticamente.
                          </strong>
                          <span>
                            Consulta el motivo antes de repetir el guardado.
                          </span><details><summary>Ver motivos</summary>{bulkSaveFailed.map((f,i)=><div key={i}>Pág. {f.pageNumber} · Pregunta {f.number}: {f.reason}</div>)}</details>
                        </div>
                      )}

                      {(examAnalysisMeta.pagesWithoutText > 0 ||
                        examAnalysisMeta.pagesWithTextNoQuestions > 0 ||
                        examAnalysisMeta.errors > 0) && (
                        <div className="examMapNotes">
                          {examAnalysisMeta.pagesWithTextNoQuestions > 0 && (
                            <span>
                              {examAnalysisMeta.pagesWithTextNoQuestions} pág. con texto pero sin encabezados de pregunta: podrían ser lecturas.
                            </span>
                          )}
                          {examAnalysisMeta.pagesWithoutText > 0 && (
                            <span>
                              {examAnalysisMeta.pagesWithoutText} pág. sin texto reconocible: requieren revisión o recorte manual.
                            </span>
                          )}
                          {examAnalysisMeta.errors > 0 && (
                            <span>
                              {examAnalysisMeta.errors} pág. no pudo analizarse.
                            </span>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </section>
              )}

              <div className="workspace teacherCompactWorkspace" ref={questionWorkspaceRef}
                onPointerDownCapture={()=>{++teacherInteractionRef.current;}}
                onKeyDownCapture={()=>{++teacherInteractionRef.current;}}
                onClickCapture={()=>{++teacherInteractionRef.current;}}
                onChangeCapture={()=>{++teacherInteractionRef.current;}}>
                <section className="pdfPanel">
                  <div className="panelHeader">
                    <div>
                      <h2>Página del examen</h2>
                      {SHOW_DIAGNOSTICS && <p>Elige qué estás trabajando y usa la detección automática como ayuda.</p>}
                    </div>
                    {SHOW_DIAGNOSTICS && <span>Detección híbrida · V36.12</span>}
                  </div>

                  <div className="pageModeBar">
                    <button
                      className={interactionMode === "question" ? "modeButton active" : "modeButton"}
                      onClick={chooseQuestionMode}
                    >
                      ✂ Recortar como pregunta
                    </button>
                    <button
                      className={interactionMode === "context" ? "modeButton active" : "modeButton"}
                      onClick={chooseContextMode}
                    >
                      ▤ Guardar como lectura
                    </button>
                  </div>

                  {interactionMode === "question" && !crossPageMode && (
                    <div className="autoDetectionBox">
                      <div className="autoDetectionHeader">
                        <div>
                          <strong>Detección automática de esta página</strong>
                          <span>
                            {pageOcrState === "busy" ? "Reconociendo imagen con OCR local…" : pageHasText
                              ? `${pageDetections.length} pregunta(s) encontrada(s)${pageOcrState === "done" ? " mediante OCR · revisar" : ""}`
                              : "Sin texto seleccionable"}
                          </span>
                        </div>
                        {SHOW_DIAGNOSTICS && <span className="freeBadge">{visionEnabled ? "Local + Gemini" : "100% local"}</span>}
                      </div>

                      <div className="noDetectionMessage">
                        <div className="pageDetectionSummary">
                          <button type="button" className="miniArrowButton pdfPageArrow" aria-label="Página anterior" title="Página anterior" disabled={pageNumber===1 || navigationBlocked || examAnalysisRunning || bulkSaveRunning || continuationBlocks.length>0} onClick={previousPage}>←</button>
                          <button type="button" className="secondaryButton slimNavButton" disabled={navigationBlocked || navigationIndex<=0} onClick={()=>navigateQuestion(-1)}>← Pregunta anterior</button>
                          <strong>{navigationIndex>=0 ? `Pregunta ${questionNumber} · ${navigationIndex+1} de ${navigationItems.length}` : "Selecciona una pregunta"}</strong>
                          <button type="button" className="secondaryButton slimNavButton" disabled={navigationBlocked || navigationIndex<0 || navigationIndex>=navigationItems.length-1} onClick={()=>navigateQuestion(1)}>Pregunta siguiente →</button>
                          <select className="questionInput compactSelect" aria-label="Ir a pregunta" value={navigationIndex>=0 ? String(navigationIndex):""} disabled={navigationBlocked} onChange={e=>{if(e.target.value!==""){const item=navigationItems[Number(e.target.value)];openExamDetection(item,Boolean(item.needsReview || item.visualBox));}}}>
                            <option value="">Ir a pregunta…</option>
                            {navigationItems.map((item,index)=><option key={`${item.pageNumber}:${item.number}`} value={index}>Pregunta {item.number} · Pág. {item.pageNumber}</option>)}
                          </select>
                          <button type="button" className="miniArrowButton pdfPageArrow" aria-label="Página siguiente" title="Página siguiente" disabled={!pdf || pageNumber===pdf.numPages || navigationBlocked || examAnalysisRunning || bulkSaveRunning || continuationBlocks.length>0} onClick={nextPage}>→</button>
                        </div>
                        {!examAnalysis.length && <small>Para navegar por todo el examen, usa «Analizar examen completo».</small>}
                        {visionEnabled && <p role="status" aria-live="polite">{currentVisualKey?.busy ? "Verificando clave con Gemini…" : pendingExamJump?.forceVision ? `Abriendo pregunta ${pendingExamJump.number} para revisar con Gemini…` : reviewBusy ? `Revisando con Gemini · pregunta ${questionNumber}… Puedes trabajar mientras tanto.` : selectedVisionStatus?.state==="applied" ? "Revisión con Gemini aplicada. Comprueba el recorte." : selectedVisionStatus?.state==="checked" ? "Gemini revisó la pregunta; se conserva el recorte local." : selectedVisionStatus?.state==="no-match" ? "Gemini no devolvió una propuesta válida para esta pregunta. Se conserva el recorte local." : selectedVisionStatus?.state==="preserved" ? "Revisión finalizada; se conservaron tus cambios." : selectedVisionStatus?.state==="error" ? `Gemini no disponible: ${selectedVisionStatus.detail}. Continúa localmente.` : currentVisualPage?.busy ? "Revisando página con Gemini…" : currentVisualPage?.error ? `Gemini no disponible: ${currentVisualPage.error}. Continúa localmente.` : currentVisualPage?.cacheHit ? "Análisis visual de página disponible en caché." : ""}</p>}
                        {SHOW_DIAGNOSTICS && visionEnabled && currentVisualPage && !currentVisualPage.busy && !currentVisualPage.error && Number.isFinite(currentVisualPage.usage?.totalTokenCount) && <small>Tokens de la respuesta original: {currentVisualPage.usage.totalTokenCount.toLocaleString("es-PE")}{currentVisualPage.cacheHit ? " · resultado reutilizado, sin nueva solicitud desde esta operación" : ""}.</small>}
                      </div>
                      {pageDetectionsPage===pageNumber && pageDetections.some(d=>pageDetections.filter(other=>String(other.number)===String(d.number)).length>1) && <div className="noDetectionMessage"><strong>Numeración repetida: elige el recorte local específico</strong><div className="detectedQuestionList">{pageDetections.filter(d=>!suppressFallback({...d,pageNumber},examAnalysis,discardedDetections)&&pageDetections.filter(other=>String(other.number)===String(d.number)).length>1).map((d,index)=><button type="button" key={`${d.number}-${index}`} className="detectedQuestionButton" disabled={navigationBlocked} onClick={()=>{if(!cropRef.current || window.confirm("¿Cambiar la selección actual?"))applyDetectedQuestion(d,true);}}>Pregunta {d.number} · {d.column||"local"} · opción {index+1}</button>)}</div></div>}
                      {pageOcrState === "error" && <div className="noDetectionMessage" role="status">OCR no disponible: {pageOcrError} <button type="button" className="secondaryButton" disabled={Boolean(crop) || addingContinuation || examAnalysisRunning} onClick={() => setOcrRetry(v => v + 1)}>Reintentar OCR</button></div>}
                      {!navigationItems.length && <div className="noDetectionMessage">No se detectaron preguntas. Puedes recortar manualmente o guardar la página como lectura.</div>}
                    </div>
                  )}

                  {interactionMode === "context" && (
                    <>
                    <div className="autoDetectionBox">
                      <div className="quickContextActions" style={{alignItems:"center", justifyContent:"space-between", display:"flex"}}>
                        <button type="button" className="miniArrowButton pdfPageArrow" aria-label="Página anterior" title="Página anterior" disabled={pageNumber===1 || navigationBlocked || examAnalysisRunning || bulkSaveRunning || savingContext || continuationBlocks.length>0} onClick={previousPage}>←</button>
                        <strong>Página {pageNumber} de {pdf.numPages}</strong>
                        <button type="button" className="miniArrowButton pdfPageArrow" aria-label="Página siguiente" title="Página siguiente" disabled={pageNumber===pdf.numPages || navigationBlocked || examAnalysisRunning || bulkSaveRunning || savingContext || continuationBlocks.length>0} onClick={nextPage}>→</button>
                      </div>
                    </div>
                    <div className="quickContextBox">
                      <div>
                        <strong>Guardar lectura</strong>
                        <span>
                          Ideal para textos, infografías o información que será utilizada por varias preguntas.
                        </span>
                      </div>
                      <input
                        className="questionInput"
                        value={contextTitle}
                        onChange={(e) => setContextTitle(e.target.value)}
                        placeholder={`Ej. Texto N.º 1 o Lectura ${savedContexts.length + 1}`}
                      />
                      <div className="quickContextActions">
                        <button onClick={createFullPageContext} disabled={savingContext}>
                          ▤ Guardar página completa
                        </button>
                        <button onClick={createSelectionContext} disabled={!crop || savingContext}>
                          ✂ Guardar selección
                        </button>
                      </div>
                    </div>
                    </>
                  )}

                  {crossPageMode && (
                    <div className="crossPageBanner">
                      <div>
                        <strong>
                          Continuación de la pregunta {questionNumber}
                        </strong>
                        <span>
                          Inició en la página {crossPageOriginRef.current?.pageNumber} · ahora estás en la página {pageNumber}
                        </span>
                      </div>
                      <span className="crossPageCount">
                        {crossPagePartCount} parte(s) confirmada(s)
                      </span>
                    </div>
                  )}

                  <div className="canvasWrap">
                    <canvas ref={canvasRef} className="pdfCanvas" />
                    <canvas
                      ref={overlayRef}
                      className="overlayCanvas"
                      onMouseDown={handleCanvasDown}
                      onMouseMove={handleCanvasMove}
                      onMouseUp={handleCanvasUp}
                      onMouseLeave={handleCanvasUp}
                      onTouchStart={handleCanvasDown}
                      onTouchMove={handleCanvasMove}
                      onTouchEnd={handleCanvasUp}
                    />
                  </div>

                  {(crop || crossPageMode) && interactionMode === "question" && (
                    <div className="cropEditHint">
                      <span>
                        {crossPageMode
                          ? "Selecciona únicamente la parte que continúa en esta página. Puedes moverla y ajustar sus barritas."
                          : addingContinuation
                            ? "Selecciona y ajusta el bloque donde continúa la misma pregunta."
                            : "Arrastra dentro del recorte para moverlo. Usa las barritas doradas para ajustar los bordes."}
                      </span>

                      {hasSuggestedCrop && cropAdjusted && (
                        <button onClick={resetSuggestedCrop}>
                          ↺ Restablecer sugerencia
                        </button>
                      )}
                    </div>
                  )}
                </section>

                <aside className="reviewPanel">
                  {interactionMode === "question" ? (
                    <>
                  <div className="reviewTitleRow">
                    <div>
                      <p className="eyebrow">Pregunta</p>
                      
                    </div>
                    <span className="savedCounter">{savedQuestions.length} guardadas</span>
                  </div>

                  <div className="previewBox">
                    {previewUrl ? (
                      <img src={previewUrl} alt="Vista previa del recorte" />
                    ) : (
                      <div className="emptyPreview">
                        <span>▣</span>
                        
                      </div>
                    )}
                  </div>

                  <div className="questionNumberGeminiRow">
                  <label className="fieldLabel compactFieldLabel">
                    Número de pregunta
                    <input
                      className="questionInput compactInput"
                      value={questionNumber}
                      onChange={(e) => {
                        ++teacherInteractionRef.current;
                        retainedKeyRef.current=null;
                        setCorrectAnswer(null);
                        setQuestionNumber(e.target.value.replace(/[^0-9A-Za-z.-]/g, ""));
                      }}
                      placeholder="Ej. 11"
                    />
                    {numberMismatch && <span role="alert">{printedNumbers.length>1?"El recorte incluye varios encabezados. Ajusta los límites.":`El recorte corresponde a la pregunta ${printedNumbers[0]}. Corrige el número antes de guardar.`}</span>}
                  </label>

                    {visionEnabled && <div className="geminiCompactBox">
                      <button type="button" className="geminiCompactButton" disabled={!crop || !questionNumber || navigationBlocked || reviewBusy || currentVisualKey?.busy || continuationBlocks.length>0 || examAnalysisRunning || pageDetectionsPage!==pageNumber} onClick={reviewSelectedWithGemini}>{reviewBusy || currentVisualKey?.busy ? "Revisando…" : "✦ Gemini"}</button>
                      {(reviewBusy || currentVisualKey?.busy) && <small role="status">{currentVisualKey?.busy?"Verificando clave…":"Analizando…"}</small>}
                      {currentVisualKey?.error && <small role="status" title={SHOW_DIAGNOSTICS?currentVisualKey.error:undefined}>Gemini no disponible</small>}
                      {!reviewBusy && !currentVisualKey?.busy && !currentVisualKey?.error && selectedVisionStatus?.state==="applied" && <small role="status">Recorte revisado</small>}
                    </div>}
                  </div>

                  <label className="fieldLabel compactFieldLabel">
                    Lectura asociada
                    <select
                      className="questionInput compactInput"
                      value={questionContextId}
                      onChange={(e) => setQuestionContextId(e.target.value)}
                    >
                      <option value="">Sin lectura</option>
                      {savedContexts.map((context) => (
                        <option key={context.id} value={context.id}>
                          {context.title} · {context.pages?.length || 0} pág.
                        </option>
                      ))}
                    </select>
                  </label>

                  <div className="currentAnswerBox">
                    <div className="currentAnswerHeader">
                      <strong>Respuesta correcta</strong>
                      <span>
                        {correctAnswer
                          ? `${manualCorrectAnswer === null && suggestedAnswer ? (currentVisualKey?.letter && currentSolutionDecision?.state!=="ready" ? (currentVisualKey.origin==="local"?"Clave conservada":"Sugerida por Gemini") : "Detectada automáticamente") : "Marcada"}: ${correctAnswer}`
                          : currentVisualKey?.busy ? "Verificando clave con Gemini…" : keyResolution.conflict ? "Claves en conflicto; selecciona la correcta"
                            : currentSolutionDecision && manualCorrectAnswer === null
                            ? currentSolutionDecision.reason
                            : "Puedes completarla ahora o después"}
                      </span>
                    </div>

                    <div className="currentAnswerOptions">
                      {["A", "B", "C", "D", "E"].map((letter) => (
                        <button
                          key={letter}
                          type="button"
                          className={
                            correctAnswer === letter
                              ? "answerChoice active"
                              : "answerChoice"
                          }
                          aria-pressed={correctAnswer === letter}
                          onClick={() =>
                            setCorrectAnswer(correctAnswer === letter ? "" : letter)
                          }
                        >
                          {letter}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="reviewActions">
                    <button
                      className="approveButton"
                      onClick={approveAndSave}
                      disabled={
                        !previewBlob ||
                        numberMismatch ||
                        saving ||
                        (crossPageMode && Boolean(crossPageDraft))
                      }
                    >
                      {saving ? "Guardando..." : "✓ Aprobar y guardar pregunta"}
                    </button>

                    {!crossPageMode && !addingContinuation ? (
                      <>
                        <button
                          className="continuationButton"
                          onClick={startContinuationBlock}
                          disabled={!crop || saving}
                        >
                          ＋ Añadir bloque de continuación
                        </button>

                        <button
                          className="nextPageContinuationButton"
                          onClick={startNextPageContinuation}
                          disabled={!previewBlob || saving || pageNumber >= pdf.numPages}
                        >
                          → Continúa en la página siguiente
                        </button>
                      </>
                    ) : !crossPageMode ? (
                      <div className="continuationDraftActions">
                        <button
                          className="continuationConfirm"
                          onClick={confirmContinuationBlock}
                          disabled={!continuationDraft}
                        >
                          ✓ Confirmar bloque
                        </button>
                        <button
                          className="continuationCancel"
                          onClick={cancelContinuationBlock}
                        >
                          Cancelar
                        </button>
                      </div>
                    ) : (
                      <div className="crossPageActions">
                        {crossPageDraft ? (
                          <button
                            className="continuationConfirm"
                            onClick={confirmCrossPagePart}
                          >
                            ✓ Añadir esta página
                          </button>
                        ) : (
                          <div className="crossPageInstruction">
                            Selecciona sobre el PDF la parte que continúa.
                          </div>
                        )}

                        <button
                          className="nextPageContinuationButton"
                          onClick={startNextPageContinuation}
                          disabled={
                            !previewBlob ||
                            Boolean(crossPageDraft) ||
                            pageNumber >= pdf.numPages
                          }
                        >
                          → Continuar otra página
                        </button>

                        <button
                          className="continuationCancel"
                          onClick={cancelCrossPageContinuation}
                        >
                          Cancelar continuación
                        </button>
                      </div>
                    )}

                    {continuationBlocks.length > 0 && !crossPageMode && (
                      <div className="continuationList">
                        {continuationBlocks.map((block, index) => (
                          <div key={block.id} className="continuationItem">
                            <span>Bloque {index + 2}</span>
                            <button
                              onClick={() => removeContinuationBlock(block.id)}
                            >
                              Eliminar
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    <button className="dangerButton" onClick={clearCrop}>
                      Limpiar selección
                    </button>
                  </div>

                  {previewBlob && !addingContinuation && !crossPageDraft && (
                    <AlternativeEditor key={`${pageNumber}:${questionNumber}`} alternatives={detectedAlternatives} onApply={options=>{
                      manuallyEditedAlternativesRef.current=true;
                      retainedKeyRef.current=null;
                      setDetectedAlternatives(options);
                      if (crossPageModeRef.current) crossPageAlternativesRef.current = options;
                      setCorrectAnswer(null);
                      setStatus("Alternativas corregidas. Se ha reevaluado la clave con el solucionario disponible.");
                    }}/>
                  )}

                  <div className="statusBox">{status}</div>
                    </>
                  ) : (
                    <>
                      <div className="reviewTitleRow">
                        <div>
                          <p className="eyebrow">Lectura</p>
                          <h2>Guardar lectura</h2>
                        </div>
                        <span className="savedCounter">{savedContexts.length} lectura(s)</span>
                      </div>

                      <p className="muted">
                        Guarda esta página completa o selecciona solo la parte que contiene el texto, gráfico o infografía.
                      </p>

                      <label className="fieldLabel">
                        Nombre de la lectura
                        <input
                          className="questionInput"
                          value={contextTitle}
                          onChange={(e) => setContextTitle(e.target.value)}
                          placeholder={`Ej. Texto N.º 1`}
                        />
                      </label>

                      <div className="reviewActions">
                        <button
                          className="primaryButton"
                          onClick={createFullPageContext}
                          disabled={savingContext}
                        >
                          ▤ Guardar página completa
                        </button>
                        <button
                          className="approveButton"
                          onClick={createSelectionContext}
                          disabled={!crop || savingContext}
                        >
                          ✂ Guardar selección
                        </button>
                      </div>

                      {savedContexts.length > 0 && (
                        <div className="appendQuick">
                          <strong>Bloques de continuación</strong>
                          <p className="muted">Selecciona otra zona de esta página o navega a otra página y añádela a la misma lectura.</p>
                          <select
                            className="questionInput"
                            value={contextTargetId}
                            onChange={(e) => setContextTargetId(e.target.value)}
                          >
                            <option value="">Selecciona una lectura</option>
                            {savedContexts.map((context) => (
                              <option key={context.id} value={context.id}>
                                {context.title}
                              </option>
                            ))}
                          </select>
                          <small>{savedContexts.find(context => String(context.id) === String(contextTargetId))?.pages?.length || 0} bloque(s) guardados en esta lectura.</small>
                          <button
                            onClick={appendCurrentPageToContext}
                            disabled={!contextTargetId || savingContext}
                          >
                            + Añadir página {pageNumber} completa
                          </button>
                          <button type="button" onClick={appendSelectionToContext} disabled={!contextTargetId || !crop || savingContext || isDrawing}>
                            + Añadir bloque seleccionado
                          </button>
                        </div>
                      )}

                      <div className="statusBox">{status}</div>
                    </>
                  )}
                </aside>
              </div>

              {interactionMode === "context" && (
              <section className="contextBuilder">
                <div className="contextHeader">
                  <div>
                    <p className="eyebrow">Lecturas e infografías</p>
                    <h2>Lecturas del examen</h2>
                    <p>
                      Una lectura puede contener varios bloques de una misma página o de distintas páginas.
                    </p>
                  </div>
                  <span className="contextCount">{savedContexts.length} lectura(s)</span>
                </div>

                <div className="contextControls">
                  <label className="fieldLabel contextTitleField">
                    Nombre de la nueva lectura
                    <input
                      className="questionInput"
                      value={contextTitle}
                      onChange={(e) => setContextTitle(e.target.value)}
                      placeholder={`Ej. Texto N.º 1 o Lectura ${savedContexts.length + 1}`}
                    />
                  </label>

                  <div className="contextCreateButtons">
                    <button
                      className="contextPrimary"
                      onClick={createFullPageContext}
                      disabled={savingContext}
                    >
                      ▤ Guardar página completa como nueva lectura
                    </button>

                    <button
                      className="contextSecondary"
                      onClick={createSelectionContext}
                      disabled={!crop || savingContext}
                    >
                      ✂ Guardar selección como nueva lectura
                    </button>
                  </div>
                </div>

                <div className="appendBox">
                  <div>
                    <strong>Añadir bloques a la misma lectura</strong>
                    <p>
                      Añade otra selección de esta página o de otra página a la lectura existente.
                    </p>
                  </div>

                  <select
                    className="questionInput"
                    value={contextTargetId}
                    onChange={(e) => setContextTargetId(e.target.value)}
                  >
                    <option value="">Selecciona una lectura</option>
                    {savedContexts.map((context) => (
                      <option key={context.id} value={context.id}>
                        {context.title}
                      </option>
                    ))}
                  </select>

                  <div className="appendActions">
                    <button
                      onClick={appendCurrentPageToContext}
                      disabled={!contextTargetId || savingContext}
                    >
                      + Página {pageNumber} completa
                    </button>
                    <button
                      onClick={appendSelectionToContext}
                      disabled={!contextTargetId || !crop || savingContext}
                    >
                      + Añadir bloque seleccionado
                    </button>
                  </div>
                </div>

                {savedContexts.length === 0 ? (
                  <div className="emptySaved">
                    Todavía no has guardado ninguna lectura.
                  </div>
                ) : (
                  <div className="contextGrid">
                    {savedContexts.map((context) => (
                      <article className="contextCard" key={context.id}>
                        <div className="contextPreview">
                          {context.pages?.[0]?.imageUrl ? (
                            <img
                              src={context.pages[0].imageUrl}
                              alt={context.title}
                            />
                          ) : (
                            <span>▤</span>
                          )}
                        </div>

                        <div className="contextMeta">
                          <strong>{context.title}</strong>
                          <span>
                            {(context.pages || []).length} bloque(s) · PDF pág.{" "}
                            {(context.pages || [])
                              .map((page) => page.pageNumber)
                              .join(", ")}
                          </span>
                        </div>

                        <div className="contextPageStrip">
                          {(context.pages || []).map((page, index) => (
                            <span key={`${context.id}-${page.pageNumber}-${index}`}>
                              {page.sourceType === "selection" ? "✂" : "▤"} {page.pageNumber}
                            </span>
                          ))}
                        </div>

                        <div className="savedActions">
                          <button onClick={() => renameContext(context)}>
                            Renombrar
                          </button>
                          <button
                            className="deleteMini"
                            onClick={() => removeContext(context)}
                          >
                            Eliminar
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </section>
              )}

              {fileName && (
                <>
                  <section className="examConfigLauncher">
                    <div className="examConfigLauncherMain">
                      <div className="examConfigLauncherIcon">
                        ⚙
                      </div>

                      <div className="examConfigLauncherText">
                        <p className="eyebrow">Examen para alumnos</p>
                        <h2>
                          {examConfig.title || "Preparar examen"}
                        </h2>
                        <div className="examConfigLauncherMeta">
                          <span>
                            {savedQuestions.length} preguntas
                          </span>
                          <span>•</span>
                          <span>
                            {answeredKeyCount}/{savedQuestions.length} claves
                          </span>
                          <span>•</span>
                          <span>
                            {examConfig.durationMinutes > 0
                              ? `${examConfig.durationMinutes} min`
                              : "Sin límite"}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="examConfigLauncherActions">
                      <span
                        className={
                          examReadyForStudents
                            ? "examReadyBadge ready"
                            : "examReadyBadge pending"
                        }
                      >
                        {examReadyForStudents
                          ? "✓ Listo"
                          : "Pendiente"}
                      </span>

                      <button
                        className="openExamConfigButton"
                        onClick={() =>
                          setExamConfigPanelOpen((current) => !current)
                        }
                      >
                        {examConfigPanelOpen
                          ? "Cerrar"
                          : "⚙ Preparar examen"}
                      </button>
                    </div>
                  </section>

                  {examConfigPanelOpen && (
                    <section className="examConfigSection expanded">
                      <div className="examConfigHeader">
                        <div>
                          <p className="eyebrow">Preparar examen</p>
                          <h2>Configuración para alumnos</h2>
                          <p>
                            Define cómo se mostrará y funcionará el examen cuando lo rinda el alumno.
                          </p>
                        </div>

                        <button
                          className="closeExamConfigButton"
                          onClick={() =>
                            setExamConfigPanelOpen(false)
                          }
                        >
                          ✕ Cerrar
                        </button>
                      </div>

                      <div className="examReadinessGrid">
                        <div
                          className={
                            publication.pending === 0
                              ? "readinessCard ok"
                              : "readinessCard warning"
                          }
                        >
                          <strong>{savedQuestions.length}</strong>
                          <span>preguntas guardadas</span>
                          {publication.pending > 0 && (
                            <small>
                              {publication.pending} detecciones por confirmar
                            </small>
                          )}
                        </div>

                        <div
                          className={
                            pendingKeyCount === 0
                              ? "readinessCard ok"
                              : "readinessCard warning"
                          }
                        >
                          <strong>
                            {answeredKeyCount}/{savedQuestions.length}
                          </strong>
                          <span>claves completas</span>
                          {pendingKeyCount > 0 && (
                            <small>
                              Faltan {pendingKeyCount} respuestas
                            </small>
                          )}
                        </div>

                        <div className="readinessCard ok">
                          <strong>{savedContexts.length}</strong>
                          <span>lecturas vinculables</span>
                          <small>Opcional según el examen</small>
                        </div>
                      </div>

                      <div className="examConfigForm">
                        <EvaluationTemplates key={String(readPortalSession()?.user?.id||"")} owner={readPortalSession()?.user?.id} knownNumbers={savedQuestions.map(q=>Number(q.questionNumber)).filter(n=>Number.isInteger(n)&&n>0)} config={examConfig} onApply={patch=>{setExamConfig(current=>({...current,...patch}));setExamConfigDirty(true);}} />
                        <label className="examConfigField full">
                          <span>Nombre del examen</span>
                          <input
                            value={examConfig.title}
                            onChange={(event) =>
                              updateExamConfigField(
                                "title",
                                event.target.value
                              )
                            }
                            placeholder="Ej. Simulacro UNMSM 2026-I"
                          />
                        </label>

                        <label className="examConfigField">
                          <span>Duración (minutos)</span>
                          <input
                            type="number"
                            min="0"
                            step="5"
                            value={examConfig.durationMinutes}
                            onChange={(event) =>
                              updateExamConfigField(
                                "durationMinutes",
                                event.target.value
                              )
                            }
                          />
                          <small>
                            Usa 0 para examen sin límite de tiempo.
                          </small>
                        </label>

                        <label className="examConfigField">
                          <span>Orden de preguntas</span>
                          <select
                            value={examConfig.questionOrder}
                            onChange={(event) =>
                              updateExamConfigField(
                                "questionOrder",
                                event.target.value
                              )
                            }
                          >
                            <option value="normal">
                              Orden original
                            </option>
                            <option value="random">
                              Orden aleatorio
                            </option>
                          </select>
                        </label>

                        <label className="examToggleCard">
                          <input
                            type="checkbox"
                            checked={examConfig.allowBack}
                            onChange={(event) =>
                              updateExamConfigField(
                                "allowBack",
                                event.target.checked
                              )
                            }
                          />
                          <div>
                            <strong>Permitir volver atrás</strong>
                            <span>
                              El alumno podrá regresar a preguntas anteriores.
                            </span>
                          </div>
                        </label>

                        <label className="examToggleCard">
                          <input
                            type="checkbox"
                            checked={examConfig.showResults}
                            onChange={(event) =>
                              updateExamConfigField(
                                "showResults",
                                event.target.checked
                              )
                            }
                          />
                          <div>
                            <strong>
                              Mostrar resultado al finalizar
                            </strong>
                            <span>
                              La plataforma utiliza el sistema de calificación actual.
                            </span>
                          </div>
                        </label>

                        <label className="examConfigField full">
                          <span>Indicaciones para el alumno</span>
                          <textarea
                            rows="4"
                            value={examConfig.instructions}
                            onChange={(event) =>
                              updateExamConfigField(
                                "instructions",
                                event.target.value
                              )
                            }
                            placeholder="Indicaciones antes de comenzar..."
                          />
                        </label>
                      </div>

                      <div className="examConfigFooter">
                        <div className="examConfigState">
                          {examConfigDirty ? (
                            <span className="pending">
                              ● Cambios sin guardar
                            </span>
                          ) : (
                            <span className="saved">
                              ✓ Configuración guardada
                            </span>
                          )}

                          {examConfigSavedAt && !examConfigDirty && (
                            <small>
                              Guardado localmente en este navegador
                            </small>
                          )}
                        </div>

                        <div className="examConfigFooterActions">
                          <button
                            className="secondaryCloseConfigButton"
                            onClick={() =>
                              setExamConfigPanelOpen(false)
                            }
                          >
                            Cerrar
                          </button>

                          <button
                            className="saveExamConfigButton"
                            onClick={saveExamConfiguration}
                            disabled={!examConfigDirty}
                          >
                            ✓ Guardar configuración
                          </button>
                        </div>
                      </div>

                      {(publication.pending > 0 || publication.excluded > 0) && (
                        <div className="examConfigWarning">
                          <strong>
                            Estado de preparación:
                          </strong>
                          <span>
                            {publication.pending > 0
                              ? ` ${publication.pending} detección(es) por confirmar.`
                              : ""}
                            {publication.excluded > 0
                              ? ` ${publication.excluded} pregunta(s) guardadas sin clave válida.`
                              : ""}
                          </span>
                        </div>
                      )}

                      {examReadyForStudents && (
                        <div className="examConfigReady">
                          <strong>✓ Examen preparado</strong>
                          <span>
                            Puedes publicar las preguntas guardadas con clave válida.
                          </span>
                        </div>
                      )}
                    </section>
                  )}
                </>
              )}


              {fileName && (
                <section className="studentPublishLauncher">
                  <div className="studentPublishLauncherMain">
                    <div className="studentPublishLauncherIcon">
                      ↗
                    </div>

                    <div>
                      <p className="eyebrow">Publicación</p>
                      <h2>Publicar examen</h2>
                      <p>
                        Elige el curso correspondiente y publícalo sin pasos técnicos.
                      </p>
                    </div>
                  </div>

                  <div className="studentPublishLauncherActions">
                    <span
                      className={
                        examReadyForStudents
                          ? "publishReadyBadge ready"
                          : "publishReadyBadge pending"
                      }
                    >
                      {examReadyForStudents
                        ? "✓ Preparado"
                        : "Faltan datos"}
                    </span>

                    <button
                      className="openStudentPublishButton"
                      onClick={() => {
                        setStudentPublishPanelOpen((current) => !current);

                        if (!teacherCourses.length) {
                          loadTeacherCourses();
                        }
                      }}
                    >
                      {studentPublishPanelOpen
                        ? "Cerrar"
                        : "Publicar"}
                    </button>
                  </div>
                </section>
              )}

              {studentPublishPanelOpen && (
                <section className="studentPublishPanel simplePublishPanel">
                  <div className="studentPublishPanelHeader">
                    <div>
                      <p className="eyebrow">Publicación</p>
                      <h2>Publicar para alumnos</h2>
                      <p>
                        Las respuestas correctas no se envían en la versión del alumno.
                      </p>
                    </div>

                    <button
                      className="closeStudentPublishButton"
                      onClick={() => setStudentPublishPanelOpen(false)}
                    >
                      ✕ Cerrar
                    </button>
                  </div>

                      <div className="simplePublishDestination">
                        <div className="simplePublishDestinationText">
                          <span>Curso y salón</span>

                          {examTarget ? (
                            <>
                              <strong>
                                {examTarget.cursoNombre} ·{" "}
                                {examTarget.grupoEtiqueta}
                              </strong>
                              <small>
                                Asignación {examTarget.idAsignacion}
                              </small>
                            </>
                          ) : (
                            <>
                              <strong>
                                Selecciona dónde se publicará
                              </strong>
                              <small>
                                Solo aparecen tus cursos asignados.
                              </small>
                            </>
                          )}
                        </div>

                        <select
                          className="simplePublishSelect"
                          value={examTarget?.idAsignacion || ""}
                          onChange={(event) => {
                            const selected =
                              teacherCourses.find(
                                course =>
                                  String(course.idAsignacion) ===
                                  event.target.value
                              ) || null;

                            selectExamTarget(selected);
                          }}
                          disabled={teacherCoursesLoading}
                        >
                          <option value="">
                            Selecciona un curso y salón
                          </option>

                          {teacherCourses.map(course => (
                            <option
                              key={course.idAsignacion}
                              value={course.idAsignacion}
                            >
                              {course.cursoNombre} ·{" "}
                              {course.grupoEtiqueta}
                            </option>
                          ))}
                        </select>
                      </div>

                  {!examReadyForStudents ? (
                    <div className="studentPublishBlocked">
                      <strong>El examen todavía no está listo.</strong>
                      <span>{publication.conflict?"Hay identificadores o números duplicados entre las preguntas que se publicarían.":!publication.eligible.length?"Guarda al menos una pregunta con una clave válida para publicarla.":"Espera a que termine el análisis o guardado en curso."}</span>
                    </div>
                  ) : (
                    <>
                      <div className="studentPublishSecurity">
                        <strong>✓ Publicación protegida</strong>
                        <span>
                          Se envían preguntas, alternativas, imágenes,
                          lecturas y configuración. La clave correcta
                          permanece fuera del examen del alumno.
                        </span>
                      </div>

                      <div className="examConfigWarning" role="status">
                        <strong>{publication.eligible.length} pregunta(s) listas para publicar.</strong>
                        <span>{publication.pending ? ` ${publication.pending} por confirmar. ` : ""}{publication.excluded ? ` ${publication.excluded} guardada(s) sin clave válida no se incluirán. ` : ""}{configuredMissingCount ? ` El modelo espera ${configuredQuestionCount}; no es obligatorio completarlo.` : ""} Solo se enviarán las preguntas listas.</span>
                      </div>
                      <div className="studentPublishActions simple">
                        <button
                          className="studentPreviewButton"
                          onClick={() =>
                            createStudentPublication({
                              preview: true
                            })
                          }
                          disabled={studentPublishBusy}
                        >
                          👁 Vista previa
                        </button>

                        <button
                          className="studentGenerateButton"
                          onClick={() =>
                            createStudentPublication({
                              preview: false
                            })
                          }
                          disabled={
                            studentPublishBusy ||
                            !examTarget?.idAsignacion
                          }
                        >
                          {studentPublishBusy
                            ? "Publicando…"
                            : "Publicar examen"}
                        </button>
                      </div>

                      {studentPublishBusy &&
                        studentPublishProgress.total > 0 && (
                          <div className="studentPublishProgress">
                            <div>
                              <span>
                                {studentPublishProgress.label ||
                                  "Preparando"}
                              </span>
                              <b>
                                {studentPublishProgress.current}/
                                {studentPublishProgress.total}
                              </b>
                            </div>
                            <div className="studentPublishProgressTrack">
                              <span
                                style={{
                                  width: `${
                                    (studentPublishProgress.current /
                                      studentPublishProgress.total) *
                                    100
                                  }%`
                                }}
                              />
                            </div>
                          </div>
                        )}

                      {studentPublishInfo && (
                        <div className="simplePublishSuccess">
                          <div className="simplePublishSuccessMark">
                            ✓
                          </div>
                          <div>
                            <strong>Examen publicado</strong>
                            <span>
                              {studentPublishInfo.title} ·{" "}
                              {studentPublishInfo.course} ·{" "}
                              {studentPublishInfo.group}
                            </span>
                            {studentPublishInfo.examId && (
                              <small>
                                Código {studentPublishInfo.examId}
                              </small>
                            )}
                          </div>
                        </div>
                      )}

                      <div className="studentPublishNote">
                        El archivo se guarda automáticamente en el
                        almacenamiento privado del colegio. No necesitas
                        descargar JSON ni usar GitHub para publicar.
                      </div>
                    </>
                  )}
                </section>
              )}

              {(savedQuestions.length > 0 || savedContexts.length > 0) && (
                <section className="backupSection">
                  <div className="backupSectionHeader">
                    <div>
                      <p className="eyebrow">Respaldo portátil</p>
                      <h2>Guardar una copia del examen</h2>
                      <p>
                        Incluye recortes, opciones, clave y lecturas. No incluye el PDF original para mantener el archivo más ligero.
                      </p>
                    </div>

                    <span className="freeBadge">100% local</span>
                  </div>

                  <div className="backupStats">
                    <div>
                      <strong>{savedQuestions.length}</strong>
                      <span>preguntas</span>
                    </div>
                    <div>
                      <strong>{savedContexts.length}</strong>
                      <span>lecturas</span>
                    </div>
                    <div>
                      <strong>{answeredKeyCount}</strong>
                      <span>claves</span>
                    </div>
                  </div>

                  <div className="backupSectionActions">
                    <button
                      className="backupMainButton"
                      onClick={exportExamBackup}
                      disabled={backupBusy}
                    >
                      {backupBusy && backupAction === "export"
                        ? `Preparando ${backupProgress.current}/${backupProgress.total}`
                        : "↓ Exportar archivo .copacabana"}
                    </button>

                    <label className="backupSecondaryButton">
                      ↑ Restaurar respaldo
                      <input
                        type="file"
                        accept=".copacabana,application/json,application/gzip,application/octet-stream"
                        onChange={importExamBackup}
                        hidden
                      />
                    </label>
                  </div>

                  {backupBusy && backupProgress.total > 0 && (
                    <div className="backupProgressTrack">
                      <span
                        style={{
                          width: `${Math.min(
                            100,
                            (backupProgress.current / backupProgress.total) * 100
                          )}%`
                        }}
                      />
                    </div>
                  )}
                </section>
              )}

              {savedQuestions.length > 0 && (
                <section className="answerKeySection">
                  <div className="answerKeyHeader">
                    <div>
                      <p className="eyebrow">Clave del examen</p>
                      <h2>Respuestas correctas</h2>
                      <p>
                        Marca A–E. Cada cambio se guarda automáticamente en este navegador.
                      </p>
                    </div>

                    <div className="answerKeySummary">
                      <strong>
                        {answeredKeyCount}/{savedQuestions.length}
                      </strong>
                      <span>completadas</span>
                    </div>
                  </div>

                  <div
                    className={
                      answerKeyOpen
                        ? "answerKeyToolbar"
                        : "answerKeyToolbar collapsed"
                    }
                  >
                    {answerKeyOpen && (
                      <div className="answerKeyFilters">
                        {[
                          ["all", `Todas (${savedQuestions.length})`],
                          ["pending", `Pendientes (${pendingKeyCount})`],
                          ["answered", `Completas (${answeredKeyCount})`]
                        ].map(([value, label]) => (
                          <button
                            key={value}
                            className={
                              answerKeyFilter === value
                                ? "answerKeyFilter active"
                                : "answerKeyFilter"
                            }
                            onClick={() => setAnswerKeyFilter(value)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    )}

                    <button
                      className="answerKeyToggle"
                      onClick={() =>
                        setAnswerKeyOpen((current) => !current)
                      }
                    >
                      {answerKeyOpen ? "Ocultar clave" : "Mostrar clave"}
                    </button>
                  </div>

                  {answerKeyOpen && (
                    <>
                      {filteredAnswerKeyQuestions.length > 0 ? (
                        <div className="answerKeyGrid">
                          {filteredAnswerKeyQuestions.map((question) => (
                            <div
                              className={
                                question.correctAnswer
                                  ? "answerKeyRow completed"
                                  : "answerKeyRow"
                              }
                              key={question.id}
                            >
                              <div className="answerQuestionNumber">
                                <span>Pregunta</span>
                                <strong>{question.questionNumber}</strong>
                              </div>

                              <div className="answerLetters">
                                {["A", "B", "C", "D", "E"].map(
                                  (letter) => (
                                    <button
                                      key={letter}
                                      type="button"
                                      disabled={
                                        answerSavingId === question.id
                                      }
                                      className={
                                        question.correctAnswer === letter
                                          ? "answerLetter active"
                                          : "answerLetter"
                                      }
                                      onClick={() =>
                                        setSavedQuestionAnswer(
                                          question,
                                          letter
                                        )
                                      }
                                      title={`Pregunta ${question.questionNumber}: ${letter}`}
                                    >
                                      {letter}
                                    </button>
                                  )
                                )}
                              </div>

                              <div className="answerStatus">
                                {answerSavingId === question.id ? (
                                  <span>Guardando…</span>
                                ) : question.correctAnswer ? (
                                  <strong>
                                    ✓ {question.correctAnswer}
                                  </strong>
                                ) : (
                                  <span>Pendiente</span>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="answerKeyEmpty">
                          {answerKeyFilter === "pending"
                            ? "No quedan respuestas pendientes."
                            : "No hay preguntas en este filtro."}
                        </div>
                      )}
                    </>
                  )}
                </section>
              )}

              <section
                className={
                  bankOpen
                    ? "savedSection"
                    : "savedSection collapsed"
                }
              >
                <div className="savedHeader">
                  <div>
                    <p className="eyebrow">Banco local</p>
                    <h2>Preguntas guardadas</h2>
                  </div>

                  <div className="savedHeaderActions">
                    <span>{savedQuestions.length} en este PDF</span>

                    <button
                      className="bankToggle"
                      onClick={() =>
                        setBankOpen((current) => !current)
                      }
                    >
                      {bankOpen
                        ? "Ocultar banco"
                        : "Mostrar banco"}
                    </button>
                  </div>
                </div>

                {bankOpen && (
                  <>
                    {savedQuestions.length === 0 ? (
                      <div className="emptySaved">
                        Todavía no has aprobado ninguna pregunta.
                      </div>
                    ) : (
                      <div className="savedGrid">
                        {savedQuestions.map((question) => (
                          <article className="savedCard" key={question.id}>
                            <div className="savedThumb">
                              <img
                                src={question.imageUrl}
                                alt={`Pregunta ${question.questionNumber}`}
                              />
                            </div>

                            <div className="savedMeta">
                              <strong>Pregunta {question.questionNumber}</strong>
                              <span>Página {question.pageNumber}</span>
                              {question.alternatives?.length > 0 && (
                                <span className="savedAltCount">
                                  {question.alternatives.length} alternativa(s) detectada(s)
                                </span>
                              )}

                              <span
                                className={
                                  question.correctAnswer
                                    ? "savedAnswerBadge ready"
                                    : "savedAnswerBadge pending"
                                }
                              >
                                {question.correctAnswer
                                  ? `Clave: ${question.correctAnswer}`
                                  : "Clave pendiente"}
                              </span>

                              <select
                                className="miniContextSelect"
                                value={question.contextId || ""}
                                onChange={(e) =>
                                  changeSavedQuestionContext(
                                    question,
                                    e.target.value
                                  )
                                }
                              >
                                <option value="">Sin lectura</option>
                                {savedContexts.map((context) => (
                                  <option key={context.id} value={context.id}>
                                    {context.title}
                                  </option>
                                ))}
                              </select>
                            </div>

                            <div className="savedActions">
                              <button onClick={() => renameSaved(question)}>
                                Editar N.º
                              </button>
                              <button
                                className="deleteMini"
                                onClick={() => removeSaved(question)}
                              >
                                Eliminar
                              </button>
                            </div>
                          </article>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </section>
            </>
          )}
        </main>
      </div>
    </div>
  );
}

function readPortalSession() {
  try {
    const raw = sessionStorage.getItem(PORTAL_SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function ProfessorAccessGate() {
  const [accessState, setAccessState] = useState("checking");

  useEffect(() => {
    let active = true;
    const session = readPortalSession();

    if (
      !session ||
      session.role !== "teacher" ||
      !session.token
    ) {
      sessionStorage.removeItem(PORTAL_SESSION_KEY);
      window.location.replace("?modo=portal");

      return () => {
        active = false;
      };
    }

    platformService
      .validateTeacherSession(session)
      .then(() => {
        if (active) {
          setAccessState("allowed");
        }
      })
      .catch(() => {
        sessionStorage.removeItem(PORTAL_SESSION_KEY);
        window.location.replace("?modo=portal");
      });

    return () => {
      active = false;
    };
  }, []);

  if (accessState !== "allowed") {
    return (
      <div
        style={{
          minHeight: "100vh",
          display: "grid",
          placeItems: "center",
          background: "#f4f7fb",
          color: "#0b294d",
          fontFamily: "system-ui, sans-serif"
        }}
      >
        <div style={{ textAlign: "center" }}>
          <strong>Verificando acceso docente…</strong>
          <div
            style={{
              marginTop: 8,
              fontSize: 13,
              color: "#748295"
            }}
          >
            COPACABANA · Acceso seguro
          </div>
        </div>
      </div>
    );
  }

  return <App />;
}

const pageParams = new URLSearchParams(window.location.search);
const pageMode = pageParams.get("modo");

createRoot(document.getElementById("root")).render(
  pageMode === "alumno"
    ? <StudentExamApp />
    : pageMode === "portal"
      ? <PortalApp />
      : <ProfessorAccessGate />
);
