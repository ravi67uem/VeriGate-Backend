const XLSX = require("xlsx");
const JSZip = require("jszip");
const { formatDateSlug, excelSerialToDate, formatDateTime } = require("./date");

function buyerFirstWord(buyer) {
  if (buyer === undefined || buyer === null) return "unknown";
  const s = String(buyer).trim();
  if (!s || s === "0") return "unknown";
  return s.split(/\s+/)[0];
}

function last4Digits(value) {
  const digits = String(value).replace(/\D+/g, "");
  if (!digits) return "";
  return digits.length > 4 ? digits.slice(-4) : digits;
}

function sanitizeCampaignName(camp) {
  if (camp === undefined || camp === null) return "unknown";
  return String(camp).trim().toLowerCase().replace(/\s+/g, "");
}

function cleanForwardedAndCaller(rows, colForwarded, colCaller) {
  return rows.filter((r) => {
    let fn = r[colForwarded];
    let ci = r[colCaller];

    fn = fn === undefined || fn === null ? "" : String(fn).trim();
    ci = ci === undefined || ci === null ? "" : String(ci).trim();

    if (!fn || fn === "0" || fn === "0.0") return false;

    const ciLower = ci.toLowerCase();
    if (ciLower === "anonymous" || ciLower === "restricted") return false;

    r[colForwarded] = fn;
    r[colCaller] = ci;
    return true;
  });
}

function isAnsweredCall(row, colBill) {
  const dispKey = Object.keys(row).find(k => k.trim().toLowerCase() === "disposition");
  if (dispKey) {
    const dispVal = String(row[dispKey]).trim().toLowerCase();
    return dispVal === "answered" || dispVal === "answer";
  }
  const duration = parseInt(row[colBill], 10);
  return !isNaN(duration) && duration > 0;
}

function adjustBillseconds(rows, colBill) {
  rows.forEach((r) => {
    if (r[colBill] === undefined) return;
    let v = r[colBill];
    if (v === null || v === "") v = 0;
    v = parseInt(v, 10);
    if (isNaN(v)) v = 0;

    if (v > 0 && isAnsweredCall(r, colBill)) {
      v += 12;
    }

    r[colBill] = v;
  });
  return rows;
}


function convertCallStart(rows, colCallStart) {
  rows.forEach((r) => {
    const v = r[colCallStart];
    if (v === undefined || v === null || v === "") return;

    if (v instanceof Date) {
      r[colCallStart] = formatDateTime(v);
      return;
    }

    const num = Number(v);
    if (!isNaN(num)) {
      const dt = excelSerialToDate(num);
      if (dt) r[colCallStart] = formatDateTime(dt);
    }
  });
}

function dropUnwantedColumns(rows) {
  const DROP = new Set([
    "did", "call_answer", "call_end", "missed", "tta", "duplicate",
    "caller_valid", "caller_voip", "abuse_caller", "fraudscore",
    "caller_carrier", "caller_linetype", "caller_risky", "caller_country",
    "caller_name", "caller_spammer", "recordingfile", "ringseconds",
    "routing_attempt", "duration", "recordingurl",
    "talk time", "ring time", "destination", "fraud score", "carrier", "line type"
  ]);
  return rows.map((row) => {
    const out = {};
    Object.keys(row).forEach((k) => {
      if (!DROP.has(String(k).toLowerCase().trim())) out[k] = row[k];
    });
    return out;
  });
}

function groupByCampaign(rows, colCamp) {
  const map = new Map();
  rows.forEach((r) => {
    const camp = r[colCamp] === undefined || r[colCamp] === null ? "" : String(r[colCamp]).trim();
    if (!camp) return;
    if (!map.has(camp)) map.set(camp, []);
    map.get(camp).push(r);
  });
  return map;
}

function uniqueRowsByCallerId(rows, colCaller) {
  const seen = new Set();
  const result = [];
  rows.forEach((r) => {
    const ci = r[colCaller] === undefined || r[colCaller] === null ? "" : String(r[colCaller]).trim();
    if (!ci) return;
    if (seen.has(ci)) return;
    seen.add(ci);
    result.push(r);
  });
  return result;
}

async function buildZipFromRows(rows, dateStr) {
  const isDialcs = rows.isDialcs || false;
  const isRox = rows.isRox || false;
  const { slug: dateSlug, weekday } = formatDateSlug(dateStr);

  const keys = Object.keys(rows[0] || {});
  
  const findKey = (candidates) => {
    for (const cand of candidates) {
      const found = keys.find(k => k.trim().toLowerCase().replace(/[\s_./-]+/g, "") === cand);
      if (found) return found;
    }
    return null;
  };

  const colBuyer = findKey(["buyername", "buyernam", "buyer", "salesname"]) || keys[0] || "buyername";
  const colCamp = findKey(["campname", "campnam", "campaign", "camp"]) || "campname";
  const colBill = findKey(["billseconds", "duration", "talktime", "totaltime"]) || "billseconds";
  const colForwarded = findKey(["forwardednumber", "targetnumber", "targetnum", "dialedno", "forwardto"]) || "forwardednumber";
  const colCaller = findKey(["callerid", "caller", "callernumber", "callernum"]) || "callerid";
  const colCallStart = findKey(["callstart", "calldate", "datetime", "date"]) || null;
  const colTargetName = findKey(["targetname", "target", "targetnam"]) || null;

  const hasTargetName = Boolean(colTargetName && rows.some((r) => r[colTargetName] !== undefined && r[colTargetName] !== null && String(r[colTargetName]).trim() !== ""));
  const isDialcsMode = isDialcs || hasTargetName;

  const required = [colCamp, colForwarded, colCaller, colBuyer];
  required.forEach((col) => {
    const hasCol = rows.some((r) => Object.prototype.hasOwnProperty.call(r, col));
    if (!hasCol) throw new Error("Missing required column: " + col);
  });

  rows = dropUnwantedColumns(rows);
  rows = cleanForwardedAndCaller(rows, colForwarded, colCaller);
  rows = adjustBillseconds(rows, colBill);
  if (colCallStart) convertCallStart(rows, colCallStart);

  if (isDialcs) {
    rows.forEach((r) => {
      let v = r[colBill];
      if (v === undefined || v === null || v === "") v = 0;
      v = parseInt(v, 10);
      if (isNaN(v)) v = 0;

      // Make 0 sec call to 45 sec
      if (v === 0) {
        v = 45;
      }
      r[colBill] = v;

      // Convert time in minute as well
      r["billminutes"] = Number((v / 60).toFixed(2));
      r["Duration (Min)"] = Number((v / 60).toFixed(2));
    });
  }

  // Convert billseconds to HMS format for the generated reports
  rows.forEach((r) => {
    if (r[colBill] !== undefined && r[colBill] !== null) {
      let secs = parseInt(r[colBill], 10);
      if (isNaN(secs)) secs = 0;
      if (isRox) {
        if (secs === 0) {
          secs = 45;
        }
        r["Time"] = secondsToHmsSingleHour(secs);
        delete r[colBill];
      } else {
        r[colBill] = secondsToHMS(secs);
      }
    }
  });

  const zip = new JSZip();
  const campMap = groupByCampaign(rows, colCamp);
  
  for (const [camp, campRows] of campMap.entries()) {
    const campTag = sanitizeCampaignName(camp);
    const campFolder = zip.folder(campTag || "campaign");
    const txtLines = [];
    const buyerStats = {};
    let totalCallsCampaign = 0;
    const usedFilenames = new Set();

    const uniqueCallerSetCampaign = new Set();
    campRows.forEach((r) => {
      const ci = r[colCaller] === undefined || r[colCaller] === null ? "" : String(r[colCaller]).trim();
      if (ci) uniqueCallerSetCampaign.add(ci);
    });

    const targetGroups = new Map();
    campRows.forEach((r) => {
      const fn = r[colForwarded];
      if (!fn) return;

      const tn = colTargetName && r[colTargetName] !== undefined && r[colTargetName] !== null
        ? String(r[colTargetName]).trim()
        : "";

      // In Dialcs mode (or when target name is present), divide by Target Name and Forwarded Number
      const groupKey = (isDialcsMode && tn) ? `${tn}___${fn}` : String(fn);

      if (!targetGroups.has(groupKey)) {
        targetGroups.set(groupKey, {
          fn,
          targetName: tn,
          rows: []
        });
      }
      targetGroups.get(groupKey).rows.push(r);
    });

    for (const [groupKey, group] of targetGroups.entries()) {
      const { fn, targetName, rows: fnRows } = group;
      const uniqueRows = uniqueRowsByCallerId(fnRows, colCaller);
      const callsCount = uniqueRows.length;
      totalCallsCampaign += callsCount;
      if (callsCount === 0) continue;

      let buyer = buyerFirstWord(uniqueRows[0][colBuyer]);
      if ((!buyer || buyer === "unknown" || buyer === "0" || buyer.toLowerCase() === "null") && targetName) {
        buyer = buyerFirstWord(targetName.replace(/\d+$/, "")) || buyerFirstWord(targetName);
      }
      const fnLast4 = last4Digits(fn) || String(fn);

      if (!buyerStats[buyer]) {
        buyerStats[buyer] = { tfns: new Set(), calls: 0, tfnLines: [] };
      }
      buyerStats[buyer].tfns.add(fnLast4);
      buyerStats[buyer].calls += callsCount;
      buyerStats[buyer].tfnLines.push({ fnLast4, targetName, callsCount });

      // File name created as per TargetName (XXX) when targetName is present
      const namePrefix = targetName || buyer;
      let excelFilename = `${namePrefix} ${dateSlug} (${fnLast4}) - ${callsCount} calls - ${campTag}.xlsx`;
      
      if (usedFilenames.has(excelFilename)) {
        let counter = 2;
        while (usedFilenames.has(`${namePrefix} (${counter}) ${dateSlug} (${fnLast4}) - ${callsCount} calls - ${campTag}.xlsx`)) {
          counter++;
        }
        excelFilename = `${namePrefix} (${counter}) ${dateSlug} (${fnLast4}) - ${callsCount} calls - ${campTag}.xlsx`;
      }
      usedFilenames.add(excelFilename);
      
      let rowsToExport = uniqueRows;
      if (isRox) {
        rowsToExport = uniqueRows.map((r) => ({
          "Date/Time": r["call_start"],
          "Caller Number": r["callerid"],
          "Forward To": r["forwardednumber"],
          "Sales Name": r["buyername"],
          "Disposition": r["Disposition"],
          "Time": r["Time"],
          "Call Status": r["Call Status"],
          "Dial Status": r["Dial Status"]
        }));
      }

      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.json_to_sheet(rowsToExport);
      XLSX.utils.book_append_sheet(wb, ws, "Calls");
      const wbout = XLSX.write(wb, { bookType: "xlsx", type: "buffer" });
      campFolder.file(excelFilename, wbout);
    }

    const buyerNames = Object.keys(buyerStats);
    buyerNames.forEach((buyer) => {
      const info = buyerStats[buyer];
      info.tfnLines.forEach((t) => {
        const lineIdentifier = t.targetName || buyer;
        txtLines.push(`${lineIdentifier} ${dateSlug} ${campTag} ${t.fnLast4} ${t.callsCount}`);
      });
      txtLines.push("-----------------------------------------");
      txtLines.push(`${buyer} - ${info.tfns.size} tfn - ${info.calls} calls - ${dateSlug} ${weekday}`);
      txtLines.push("-----------------------------------------");
      txtLines.push("");
    });

    const uniqueCallersCampaign = uniqueCallerSetCampaign.size;
    txtLines.push(`TOTAL\t${totalCallsCampaign}`);
    txtLines.push(`Uniuqe  ${uniqueCallersCampaign}`);
    txtLines.push(`REPEAT  ${totalCallsCampaign - uniqueCallersCampaign}`);

    campFolder.file(`${dateSlug} ${campTag} CDR.txt`, txtLines.join("\n"));
  }

  return await zip.generateAsync({ type: "nodebuffer" });
}

function secondsToHMS(seconds) {
  const s = Math.max(0, Math.round(seconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  return [
    String(hrs).padStart(2, '0'),
    String(mins).padStart(2, '0'),
    String(secs).padStart(2, '0')
  ].join(':');
}

function secondsToHmsSingleHour(seconds) {
  const s = Math.max(0, Math.round(seconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function hmsToSeconds(hms) {
  if (hms === undefined || hms === null) return 0;
  
  if (typeof hms === "number") {
    if (hms < 1) {
      return Math.round(hms * 86400);
    }
    return Math.round(hms);
  }
  
  let str = String(hms).trim();
  if (!str) return 0;
  
  // Remove any leading or trailing single/double quotes (e.g. '01:09:58 -> 01:09:58)
  str = str.replace(/^['"]|['"]$/g, "");
  
  const num = Number(str);
  if (!isNaN(num)) {
    if (num < 1) {
      return Math.round(num * 86400);
    }
    return Math.round(num);
  }
  
  const parts = str.split(":").map(Number);
  if (parts.length === 3) {
    return (isNaN(parts[0]) ? 0 : parts[0]) * 3600 + 
           (isNaN(parts[1]) ? 0 : parts[1]) * 60 + 
           (isNaN(parts[2]) ? 0 : parts[2]);
  }
  if (parts.length === 2) {
    return (isNaN(parts[0]) ? 0 : parts[0]) * 60 + 
           (isNaN(parts[1]) ? 0 : parts[1]);
  }
  
  return 0;
}

function normalizeVoxeraRows(rows) {
  if (!rows || rows.length === 0) return rows;

  // Detect Voxera format by checking for "CDR Reports" preamble
  const firstKey = Object.keys(rows[0])[0];
  const firstVal = String(rows[0][firstKey] || "");
  const isVoxera = firstKey.includes("CDR Reports") || firstVal.includes("CDR Reports");

  if (!isVoxera) return rows;

  // Find headers (usually at index 3 or nearby)
  let headerRowIndex = -1;
  let headers = [];

  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const vals = Object.values(rows[i]).map(v => String(v).toLowerCase());
    if (vals.includes("campaign") || vals.includes("sales name") || vals.includes("caller number")) {
      headerRowIndex = i;
      headers = Object.values(rows[i]);
      break;
    }
  }

  if (headerRowIndex === -1) return rows;

  const dataRows = rows.slice(headerRowIndex + 1);
  return dataRows.map(row => {
    const obj = {};
    const rowValues = Object.values(row);
    headers.forEach((h, idx) => {
      if (!h) return;
      const cleanH = h.trim().toLowerCase();
      const val = rowValues[idx];

      if (cleanH === "sales name") obj["buyername"] = val;
      else if (cleanH === "campaign") obj["campname"] = val;
      else if (cleanH === "duration") obj["billseconds"] = hmsToSeconds(val);
      else if (cleanH === "forward to") obj["forwardednumber"] = val;
      else if (cleanH === "caller number") obj["callerid"] = val;
      else if (cleanH === "date/time") obj["call_start"] = val;
      else obj[h] = val;
    });
    return obj;
  }).filter(r => r.buyername || r.campname);
}

function normalizeDialcsRows(rows) {
  if (!rows || rows.length === 0) return rows;
  
  // Check if it's Dialcs format (using relaxed/normalized keys check)
  const keys = Object.keys(rows[0] || {}).map(k => k.trim().toLowerCase().replace(/[\s_./-]+/g, ""));
  const isDialcs = (keys.includes("targetname") || keys.includes("talktime") || keys.includes("totaltime")) && 
                   (keys.includes("callernumber") || keys.includes("callernum") || keys.includes("callerid") || keys.includes("caller")) && 
                   (keys.includes("targetnumber") || keys.includes("targetnum") || keys.includes("dialedno") || keys.includes("forwardednumber"));
  
  if (!isDialcs) return rows;

  const result = rows.map(row => {
    const obj = {};
    
    // First, check if talk time is present, as it is the most accurate billable duration
    let hasTalkTime = false;
    for (const key of Object.keys(row)) {
      const cleanH = key.trim().toLowerCase().replace(/[\s_./-]+/g, "");
      if (cleanH === "talktime") {
        hasTalkTime = true;
        break;
      }
    }

    for (const [key, val] of Object.entries(row)) {
      const cleanH = key.trim().toLowerCase().replace(/[\s_./-]+/g, "");
      
      if (cleanH === "buyername" || cleanH === "buyernam" || cleanH === "buyer" || (key.trim() === "" && obj["buyername"] === undefined)) {
        obj["buyername"] = val;
      } else if (cleanH === "campaign" || cleanH === "campname" || cleanH === "campnam" || cleanH === "camp") {
        obj["campname"] = val;
      } else if (cleanH === "targetnumber" || cleanH === "targetnum" || cleanH === "forwardednumber" || cleanH === "forwardto") {
        obj["forwardednumber"] = val;
      } else if (cleanH === "dialedno") {
        if (!obj["forwardednumber"]) {
          obj["forwardednumber"] = val;
        }
      } else if (cleanH === "targetname" || cleanH === "targetnam" || cleanH === "target") {
        obj["Target Name"] = val;
      } else if (cleanH === "callernumber" || cleanH === "callernum" || cleanH === "callerid" || cleanH === "caller") {
        obj["callerid"] = val;
      } else if (cleanH === "calldate" || cleanH === "callstart") {
        obj["call_start"] = val;
      } else if (cleanH === "talktime") {
        obj["billseconds"] = hmsToSeconds(val);
      } else if (cleanH === "totaltime") {
        if (!hasTalkTime) {
          obj["billseconds"] = hmsToSeconds(val);
        }
      } else if (cleanH === "billseconds" || cleanH === "billsec") {
        if (obj["billseconds"] === undefined) {
          obj["billseconds"] = typeof val === "string" && val.includes(":") ? hmsToSeconds(val) : (parseInt(val, 10) || 0);
        }
      } else {
        // Keep the original key case for other custom columns so they don't get destroyed
        obj[key] = val;
      }
    }

    if ((!obj["buyername"] || obj["buyername"] === "NULL" || obj["buyername"] === "null") && obj["Target Name"]) {
      obj["buyername"] = buyerFirstWord(obj["Target Name"].replace(/\d+$/, "")) || buyerFirstWord(obj["Target Name"]);
    }

    return obj;
  });
  result.isDialcs = true;
  return result;
}

function normalizeRoxRows(rows) {
  if (!rows || rows.length === 0) return rows;
  
  // Check if it's Rox format
  const keys = Object.keys(rows[0] || {}).map(k => k.trim().toLowerCase().replace(/[\s_./-]+/g, ""));
  const isRox = keys.includes("salesname") && keys.includes("forwardto") && keys.includes("billsec");
  
  if (!isRox) return rows;

  const result = rows.map(row => {
    const obj = {};
    for (const [key, val] of Object.entries(row)) {
      const cleanH = key.trim().toLowerCase().replace(/[\s_./-]+/g, "");
      
      if (cleanH === "salesname") {
        obj["buyername"] = val;
      } else if (cleanH === "campaign") {
        obj["campname"] = val;
      } else if (cleanH === "forwardto") {
        obj["forwardednumber"] = val;
      } else if (cleanH === "callernumber") {
        obj["callerid"] = val;
      } else if (cleanH === "datetime") {
        obj["call_start"] = val;
      } else if (cleanH === "billsec") {
        obj["billseconds"] = parseInt(val, 10) || 0;
      } else {
        obj[key] = val;
      }
    }
    return obj;
  });
  result.isRox = true;
  return result;
}

module.exports = {
  buildZipFromRows,
  buyerFirstWord,
  last4Digits,
  sanitizeCampaignName,
  cleanForwardedAndCaller,
  adjustBillseconds,
  convertCallStart,
  dropUnwantedColumns,
  groupByCampaign,
  uniqueRowsByCallerId,
  normalizeVoxeraRows,
  normalizeDialcsRows,
  normalizeRoxRows,
  hmsToSeconds,
  secondsToHMS
};

