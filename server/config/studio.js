/**
 * What ERSS sends to Astrikos Studio (ops/studio/README.md) — the one list both sides read.
 *
 * The ERSS adapter (routes/studio.js → /api/studio/timeseries) emits one row per
 * {entity, measurement, hour}, keyed `<ref>.<Measurement>`. The Studio builder
 * (ops/studio/build-erss-platform.mjs) creates one Studio asset per entity below, with the
 * same measurement keys, and maps each key onto it in Konnekt. Change it here and both follow.
 *
 * Zones: the eleven busiest communities over the last 90 days plus Dubai Silicon Oasis, where
 * the trial runs. A community's beats (Z-C0704-B01 …) count towards it.
 */

export const studioScope = {
  /** Konnekt destination table; Studio's source tags read `<table>.<ref>.<Measurement>`. */
  table: 'erss_ops',
  /** How far back a first pull goes, in days. */
  backfillDays: 90,

  zones: [
    { ref: 'Z-C0107', name: 'Muhaisnah', class: 'suburban', lat: 25.2836, lng: 55.4100 },
    { ref: 'Z-C0801', name: 'Jebel Ali Industrial', class: 'industrial', lat: 25.0147, lng: 55.0767 },
    { ref: 'Z-C0502', name: 'Business Bay', class: 'urban', lat: 25.1885, lng: 55.2653 },
    { ref: 'Z-C0106', name: 'Al Qusais', class: 'urban', lat: 25.2732, lng: 55.3841 },
    { ref: 'Z-C0703', name: 'International City', class: 'suburban', lat: 25.1661, lng: 55.4062 },
    { ref: 'Z-C0501', name: 'Downtown Dubai', class: 'urban', lat: 25.1972, lng: 55.2764 },
    { ref: 'Z-C0602', name: 'Al Quoz Industrial', class: 'industrial', lat: 25.1370, lng: 55.2264 },
    { ref: 'Z-C0401', name: 'Dubai Marina', class: 'coastal', lat: 25.0826, lng: 55.1404 },
    { ref: 'Z-C0701', name: 'Mirdif', class: 'suburban', lat: 25.2131, lng: 55.4210 },
    { ref: 'Z-C0402', name: 'Jumeirah Lake Towers', class: 'urban', lat: 25.0660, lng: 55.1446 },
    { ref: 'Z-C0802', name: 'Dubai Investments Park', class: 'industrial', lat: 24.9920, lng: 55.1759 },
    { ref: 'Z-C0704', name: 'Dubai Silicon Oasis', class: 'freezone', lat: 25.1307, lng: 55.3827 },
  ],

  /**
   * The Studio ML executions ERSS reads results from (ops/studio/train-erss-models.mjs trains
   * them), by execution name and training-result key. The bridge always uses the model file
   * Studio holds for that key now, so a retrain in Studio is picked up with no ERSS change.
   */
  ml: {
    forecast: { execution: 'ERSS · Zone demand forecast', model: 'forecasting_Prophet', horizonDays: 14 },
    surge: { execution: 'ERSS · Demand surge detection', model: 'anomaly_detection_Isolation Forest', hours: 168 },
    responseTime: { execution: 'ERSS · Response time & target breach', model: 'regression_XGBoost' },
    targetBreach: { execution: 'ERSS · Response time & target breach', model: 'classification_XGBoost' },
  },

  /** The Studio KPI folder whose values the bridge pulls. */
  kpiFolder: 'kpi/erss/',

  /** Measurement keys per kind of entity, with the unit each is in. */
  measurements: {
    zone: [
      { key: 'Calls', unit: 'calls', description: 'Emergency calls received in the hour' },
      { key: 'P1Calls', unit: 'calls', description: 'Priority 1 (life-threatening) calls in the hour' },
      { key: 'ResponseP50Sec', unit: 's', description: 'Median call-to-scene response time in the hour' },
      { key: 'WithinTargetPct', unit: '%', description: 'Share of the hour’s calls reached within the priority target' },
    ],
    hospital: [
      { key: 'EdArrivals', unit: 'calls', description: 'Ambulance patients delivered to the ED in the hour' },
      { key: 'EdOccupancyPct', unit: '%', description: 'Emergency-department beds occupied (live snapshot)' },
    ],
    ambulance: [
      { key: 'Missions', unit: 'calls', description: 'Incidents the ambulance was assigned in the hour' },
    ],
  },
};
