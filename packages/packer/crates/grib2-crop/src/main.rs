use std::env;
use std::fs::{self, File};
use std::io::{BufReader, Write};
use std::process;

use grib::{Grib2SubmessageDecoder, GridDefinitionTemplateValues};
use serde::Serialize;

#[derive(Serialize)]
struct TemporalDiag {
    reference_time: String,
    forecast_time: Option<String>,
    forecast_time_raw: Option<String>,
    /// Raw Section 4 Template 4.8 fields (if prod_template == 8)
    stat_end_year: Option<u16>,
    stat_end_month: Option<u8>,
    stat_end_day: Option<u8>,
    stat_end_hour: Option<u8>,
    stat_end_minute: Option<u8>,
    stat_end_second: Option<u8>,
    stat_num_time_ranges: Option<u8>,
    stat_process_type: Option<u8>,
    stat_time_range_unit: Option<u8>,
    stat_time_range_length: Option<u32>,
}

#[derive(Serialize)]
struct Stats {
    count: usize,
    nan_count: usize,
    min: Option<f32>,
    max: Option<f32>,
}

#[derive(Serialize)]
struct SubmessageDiag {
    index: usize,
    discipline: u8,
    category: Option<u8>,
    parameter: Option<u8>,
    grid_shape: (usize, usize),
    grid_template: u16,
    prod_template: u16,
    repr_template: u16,
    temporal: TemporalDiag,
    global_stats: Stats,
    nz_crop_stats: Option<Stats>,
    wellington_value: Option<f32>,
    auckland_value: Option<f32>,
}

fn compute_stats(vals: &[f32]) -> Stats {
    let mut nan_count = 0usize;
    let mut min_v = f32::INFINITY;
    let mut max_v = f32::NEG_INFINITY;
    for &v in vals {
        if v.is_nan() {
            nan_count += 1;
        } else {
            if v < min_v {
                min_v = v;
            }
            if v > max_v {
                max_v = v;
            }
        }
    }
    Stats {
        count: vals.len(),
        nan_count,
        min: if min_v.is_finite() { Some(min_v) } else { None },
        max: if max_v.is_finite() { Some(max_v) } else { None },
    }
}

/// Crop global 0.25deg GFS grid (ni=1440, nj=721, lat 90..-90 N->S, lon 0..359.75 E)
/// to NZ/Tasman: lon 150.0..190.0 (161 cols), lat -52.0..-28.0 (97 rows), flipped to south-to-north.
fn crop_nz_0p25(values: &[f32], ni: usize, nj: usize) -> Option<Vec<f32>> {
    if ni != 1440 || nj != 721 || values.len() != ni * nj {
        return None;
    }
    let width = 161usize; // 150.0 .. 190.0 at 0.25deg
    let height = 97usize; // -52.0 .. -28.0 at 0.25deg
    let mut out = vec![f32::NAN; width * height];

    // Global row r_src corresponds to lat = 90.0 - r_src * 0.25
    // Target row r_dst (0..97, south-to-north) corresponds to lat = -52.0 + r_dst * 0.25
    // => r_src = round((90.0 - lat) / 0.25) = 568 - r_dst
    // Target col c_dst (0..161) corresponds to lon = 150.0 + c_dst * 0.25
    // => c_src = (600 + c_dst) % 1440
    for r_dst in 0..height {
        let r_src = 568 - r_dst;
        let src_row_off = r_src * ni;
        let dst_row_off = r_dst * width;
        for c_dst in 0..width {
            let c_src = (600 + c_dst) % ni;
            out[dst_row_off + c_dst] = values[src_row_off + c_src];
        }
    }
    Some(out)
}

/// Validates that a GRIB2 submessage matches the expected NOAA GFS 0.25° global
/// Lat/Lon Template 3.0 grid (90°N -> -90°S, 0°E -> 359.75°E, 0.25° step, scanning mode 0).
fn validate_gfs_0p25_grid(grid_def: &grib::GridDefinition) -> Result<(), String> {
    let tmpl = GridDefinitionTemplateValues::try_from(grid_def)
        .map_err(|e| format!("Failed to decode GridDefinitionTemplateValues: {e}"))?;
    match tmpl {
        GridDefinitionTemplateValues::Template0(def) => {
            let scan = def.lat_lon.scanning_mode.0;
            if scan != 0 {
                return Err(format!(
                    "Unexpected GRIB2 scanning mode: 0b{scan:08b} (expected 0b00000000)"
                ));
            }
            if def.lat_lon.grid.first_point_lat != 90_000_000
                || def.lat_lon.grid.first_point_lon != 0
            {
                return Err(format!(
                    "Unexpected GRIB2 grid origin: lat={} lon={} microdeg (expected 90000000, 0)",
                    def.lat_lon.grid.first_point_lat, def.lat_lon.grid.first_point_lon
                ));
            }
            if def.lat_lon.i_direction_inc != 250_000 || def.lat_lon.j_direction_inc != 250_000 {
                return Err(format!(
                    "Unexpected GRIB2 grid step: di={} dj={} microdeg (expected 250000, 250000)",
                    def.lat_lon.i_direction_inc, def.lat_lon.j_direction_inc
                ));
            }
            Ok(())
        }
        other => Err(format!(
            "Unsupported GRIB2 grid template (expected Template0 Lat/Lon): {other:?}"
        )),
    }
}

/// Parses GRIB2 Product Definition Template 4.8 statistical time-interval fields
/// directly from `submsg.prod_def().iter()` (Section 4 payload starting at 1-based WMO octet 6,
/// so 1-based WMO octet `k` is at 0-based index `k - 6`).
fn parse_template_4_8_payload(sec4_payload: &[u8]) -> (
    Option<u16>,
    Option<u8>,
    Option<u8>,
    Option<u8>,
    Option<u8>,
    Option<u8>,
    Option<u8>,
    Option<u8>,
    Option<u8>,
    Option<u32>,
) {
    // 1-based WMO octets -> 0-based index = octet - 6:
    // Octets 35-36 (idx 29..31): year of end of overall time interval
    // Octet 37 (idx 31): month, 38 (32): day, 39 (33): hour, 40 (34): minute, 41 (35): second
    // Octet 42 (idx 36): n (number of time range specifications)
    // Octets 43-46 (idx 37..41): total number of data values missing
    // Octet 47 (idx 41): statistical process type (Code Table 4.10; 1 = Accumulation)
    // Octet 48 (idx 42): type of time increment
    // Octet 49 (idx 43): indicator of unit of time for time range (Code Table 4.4; 1 = Hour)
    // Octets 50-53 (idx 44..48): length of time range in above units
    if sec4_payload.len() < 48 {
        return (None, None, None, None, None, None, None, None, None, None);
    }
    let year = u16::from_be_bytes([sec4_payload[29], sec4_payload[30]]);
    let month = sec4_payload[31];
    let day = sec4_payload[32];
    let hour = sec4_payload[33];
    let minute = sec4_payload[34];
    let second = sec4_payload[35];
    let num_ranges = sec4_payload[36];
    let stat_proc = sec4_payload[41];
    let time_unit = sec4_payload[43];
    let time_len = u32::from_be_bytes([
        sec4_payload[44],
        sec4_payload[45],
        sec4_payload[46],
        sec4_payload[47],
    ]);
    (
        Some(year),
        Some(month),
        Some(day),
        Some(hour),
        Some(minute),
        Some(second),
        Some(num_ranges),
        Some(stat_proc),
        Some(time_unit),
        Some(time_len),
    )
}

fn inspect_file(path: &str, crop_out: Option<&str>) -> Result<(), Box<dyn std::error::Error>> {
    let f = File::open(path)?;
    let reader = BufReader::new(f);
    let grib2 = grib::from_reader(reader)?;

    let mut diags = Vec::new();
    let mut wrote_crop = false;

    for (idx, (_msg_idx, submsg)) in grib2.iter().enumerate() {
        let discipline = submsg.indicator().discipline;
        let prod_def = submsg.prod_def();
        let category = prod_def.parameter_category();
        let parameter = prod_def.parameter_number();
        let grid_shape = submsg.grid_shape()?;
        let grid_template = submsg.grid_def().grid_tmpl_num();
        let prod_template = prod_def.prod_tmpl_num();
        let repr_template = submsg.repr_def().repr_tmpl_num();

        if crop_out.is_some() {
            validate_gfs_0p25_grid(submsg.grid_def())?;
        }

        let temporal_info = submsg.temporal_raw_info();
        let forecast_time_raw = temporal_info.forecast_time_diff.map(|ft| format!("{ft:?}"));
        let forecast_time = submsg
            .temporal_info()
            .forecast_time_target
            .map(|t| t.to_rfc3339());
        let reference_time = format!("{}", temporal_info.ref_time_unchecked);

        let (
            stat_end_year,
            stat_end_month,
            stat_end_day,
            stat_end_hour,
            stat_end_minute,
            stat_end_second,
            stat_num_time_ranges,
            stat_process_type,
            stat_time_range_unit,
            stat_time_range_length,
        ) = if prod_template == 8 {
            let sec4_payload: Vec<u8> = prod_def.iter().copied().collect();
            parse_template_4_8_payload(&sec4_payload)
        } else {
            (None, None, None, None, None, None, None, None, None, None)
        };

        let decoder = Grib2SubmessageDecoder::from(submsg)?;
        let values: Vec<f32> = decoder.dispatch()?.collect();
        let global_stats = compute_stats(&values);

        let nz_crop = crop_nz_0p25(&values, grid_shape.0, grid_shape.1);
        let (nz_crop_stats, wellington_value, auckland_value) = if let Some(ref cropped) = nz_crop {
            // Wellington: lat -41.25 -> row = (-41.25 - -52.0)/0.25 = 43; lon 174.75 -> col = (174.75 - 150.0)/0.25 = 99
            let wgtn = cropped[43 * 161 + 99];
            // Auckland: lat -36.75 -> row = (-36.75 - -52.0)/0.25 = 61; lon 174.75 -> col = 99
            let akl = cropped[61 * 161 + 99];
            if let Some(out_path) = crop_out {
                if !wrote_crop {
                    let mut out_file = fs::File::create(out_path)?;
                    let mut bytes = Vec::with_capacity(cropped.len() * 4);
                    for &v in cropped {
                        bytes.extend_from_slice(&v.to_le_bytes());
                    }
                    out_file.write_all(&bytes)?;
                    wrote_crop = true;
                }
            }
            (
                Some(compute_stats(cropped)),
                if wgtn.is_nan() { None } else { Some(wgtn) },
                if akl.is_nan() { None } else { Some(akl) },
            )
        } else {
            (None, None, None)
        };

        diags.push(SubmessageDiag {
            index: idx,
            discipline,
            category,
            parameter,
            grid_shape,
            grid_template,
            prod_template,
            repr_template,
            temporal: TemporalDiag {
                reference_time,
                forecast_time,
                forecast_time_raw,
                stat_end_year,
                stat_end_month,
                stat_end_day,
                stat_end_hour,
                stat_end_minute,
                stat_end_second,
                stat_num_time_ranges,
                stat_process_type,
                stat_time_range_unit,
                stat_time_range_length,
            },
            global_stats,
            nz_crop_stats,
            wellington_value,
            auckland_value,
        });
    }

    println!("{}", serde_json::to_string_pretty(&diags)?);
    Ok(())
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 3 {
        eprintln!("Usage:\n  grib2-crop inspect <file.grib2>\n  grib2-crop crop <file.grib2> <out.f32>");
        process::exit(2);
    }
    let res = match args[1].as_str() {
        "inspect" => inspect_file(&args[2], None),
        "crop" => {
            if args.len() < 4 {
                eprintln!("Usage: grib2-crop crop <file.grib2> <out.f32>");
                process::exit(2);
            }
            inspect_file(&args[2], Some(&args[3]))
        }
        other => {
            eprintln!("Unknown command: {other}");
            process::exit(2);
        }
    };
    if let Err(err) = res {
        eprintln!("Error: {err}");
        process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_template_4_8_payload(stat_range_hours: u32, end_hour: u8) -> Vec<u8> {
        // Section 4 payload starting at 1-based WMO octet 6 (index = octet - 6)
        let mut payload = vec![0u8; 48];
        payload[2..4].copy_from_slice(&(8u16).to_be_bytes()); // Octets 8-9: Template 4.8
        payload[29..31].copy_from_slice(&(2026u16).to_be_bytes()); // Octets 35-36: year
        payload[31] = 12; // Octet 37: month
        payload[32] = 19; // Octet 38: day
        payload[33] = end_hour; // Octet 39: hour
        payload[36] = 1; // Octet 42: n time ranges
        payload[41] = 1; // Octet 47: Accumulation
        payload[43] = 1; // Octet 49: Hour
        payload[44..48].copy_from_slice(&stat_range_hours.to_be_bytes()); // Octets 50-53: range len
        payload
    }

    #[test]
    fn crop_nz_0p25_rejects_wrong_dimensions() {
        assert!(crop_nz_0p25(&vec![0.0; 100], 10, 10).is_none());
        assert!(crop_nz_0p25(&vec![0.0; 1440 * 720], 1440, 720).is_none());
    }

    #[test]
    fn crop_nz_0p25_flips_rows_wraps_antimeridian_and_aligns_nz_nodes() {
        let ni = 1440usize;
        let nj = 721usize;
        // Encode global (r_src, c_src) into each float: r_src * 10000 + c_src
        let mut global = vec![0.0f32; ni * nj];
        for r_src in 0..nj {
            for c_src in 0..ni {
                global[r_src * ni + c_src] = (r_src * 10000 + c_src) as f32;
            }
        }

        let cropped = crop_nz_0p25(&global, ni, nj).expect("valid 0.25deg global grid");
        assert_eq!(cropped.len(), 161 * 97);

        // Row 0 = lat -52.0 -> r_src = (90 - (-52)) / 0.25 = 568; Col 0 = lon 150.0 -> c_src = 600
        assert_eq!(cropped[0], (568 * 10000 + 600) as f32);

        // Top row (r_dst = 96, lat -28.0) -> r_src = 568 - 96 = 472
        assert_eq!(cropped[96 * 161], (472 * 10000 + 600) as f32);

        // Antimeridian wrap: lon 180.0 (c_dst = 120) -> c_src = 720; lon 190.0 (c_dst = 160) -> c_src = 760
        assert_eq!(cropped[120], (568 * 10000 + 720) as f32);
        assert_eq!(cropped[160], (568 * 10000 + 760) as f32);

        // Wellington (-41.25, 174.75) -> r_dst = 43 (r_src = 525), c_dst = 99 (c_src = 699)
        assert_eq!(cropped[43 * 161 + 99], (525 * 10000 + 699) as f32);

        // Chatham Islands (-44.00, 183.50 / -176.50) -> r_dst = 32 (r_src = 536), c_dst = 134 (c_src = 734)
        assert_eq!(cropped[32 * 161 + 134], (536 * 10000 + 734) as f32);
    }

    #[test]
    fn parse_template_4_8_payload_decodes_wmo_octet_offsets() {
        let p3 = make_template_4_8_payload(3, 9);
        let p6 = make_template_4_8_payload(6, 12);

        let parsed3 = parse_template_4_8_payload(&p3);
        let parsed6 = parse_template_4_8_payload(&p6);

        assert_eq!(parsed3.0, Some(2026));
        assert_eq!(parsed3.3, Some(9)); // end_hour = 9
        assert_eq!(parsed3.7, Some(1)); // stat_process_type = Accumulation
        assert_eq!(parsed3.8, Some(1)); // unit = Hour
        assert_eq!(parsed3.9, Some(3)); // stat_time_range_length = 3h

        assert_eq!(parsed6.3, Some(12)); // end_hour = 12
        assert_eq!(parsed6.9, Some(6)); // stat_time_range_length = 6h

        // Short payload returns all None safely
        assert_eq!(parse_template_4_8_payload(&[0u8; 10]).9, None);
    }
}
