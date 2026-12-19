use std::env;
use std::fs::{self, File};
use std::io::{BufReader, Write};
use std::process;

use grib::Grib2SubmessageDecoder;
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

/// Walk all GRIB2 messages & submessages in raw bytes, collecting every Section 4 slice
/// in submessage order so multi-submessage `inspect` files read the right Section 4 per index.
fn collect_all_section4_octets(raw: &[u8]) -> Vec<&[u8]> {
    let mut result = Vec::new();
    let mut off = 0usize;
    while off + 16 <= raw.len() {
        if &raw[off..off + 4] != b"GRIB" {
            off += 1;
            continue;
        }
        let msg_len = u64::from_be_bytes([
            raw[off + 8],
            raw[off + 9],
            raw[off + 10],
            raw[off + 11],
            raw[off + 12],
            raw[off + 13],
            raw[off + 14],
            raw[off + 15],
        ]) as usize;
        let msg_end = off.saturating_add(msg_len).min(raw.len());
        let mut sec_off = off + 16;
        while sec_off + 5 <= msg_end {
            if &raw[sec_off..sec_off + 4] == b"7777" {
                break;
            }
            let sec_len = u32::from_be_bytes([
                raw[sec_off],
                raw[sec_off + 1],
                raw[sec_off + 2],
                raw[sec_off + 3],
            ]) as usize;
            let sec_num = raw[sec_off + 4];
            if sec_len < 5 || sec_off + sec_len > msg_end {
                break;
            }
            if sec_num == 4 {
                result.push(&raw[sec_off..sec_off + sec_len]);
            }
            sec_off += sec_len;
        }
        off = if msg_end > off { msg_end } else { off + 16 };
    }
    result
}

fn parse_template_4_8(sec4_octets: &[u8]) -> (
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
    // GRIB2 Section 4 (1-based WMO octets; 0-based index = octet - 1):
    // Octets 35-36 (idx 34..36): year of end of overall time interval
    // Octet 37 (idx 36): month, 38 (37): day, 39 (38): hour, 40 (39): minute, 41 (40): second
    // Octet 42 (idx 41): n (number of time range specifications)
    // Octets 43-46 (idx 42..46): total number of data values missing
    // Octet 47 (idx 46): statistical process type (Code Table 4.10; 1 = Accumulation)
    // Octet 48 (idx 47): type of time increment
    // Octet 49 (idx 48): indicator of unit of time for time range (Code Table 4.4; 1 = Hour)
    // Octets 50-53 (idx 49..53): length of time range in above units
    if sec4_octets.len() < 53 {
        return (None, None, None, None, None, None, None, None, None, None);
    }
    let year = u16::from_be_bytes([sec4_octets[34], sec4_octets[35]]);
    let month = sec4_octets[36];
    let day = sec4_octets[37];
    let hour = sec4_octets[38];
    let minute = sec4_octets[39];
    let second = sec4_octets[40];
    let num_ranges = sec4_octets[41];
    let stat_proc = sec4_octets[46];
    let time_unit = sec4_octets[48];
    let time_len = u32::from_be_bytes([
        sec4_octets[49],
        sec4_octets[50],
        sec4_octets[51],
        sec4_octets[52],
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
    let raw_bytes = fs::read(path)?;
    let section4_list = collect_all_section4_octets(&raw_bytes);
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
            if let Some(sec4_octets) = section4_list.get(idx).copied() {
                parse_template_4_8(sec4_octets)
            } else {
                (None, None, None, None, None, None, None, None, None, None)
            }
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

    fn make_synthetic_grib2_message(stat_range_hours: u32, end_hour: u8) -> Vec<u8> {
        // Minimal valid GRIB2 section framing:
        // Sec 0 (16 bytes): "GRIB", reserved(2), discipline(1), edition(1)=2, total_len(8)
        // Sec 4 (53 bytes): len(4)=53, num(1)=4, payload with Template 4.8 time range
        // Sec 8 (4 bytes): "7777"
        let mut sec4 = vec![0u8; 53];
        sec4[0..4].copy_from_slice(&(53u32).to_be_bytes());
        sec4[4] = 4;
        sec4[7..9].copy_from_slice(&(8u16).to_be_bytes()); // Template 4.8
        sec4[34..36].copy_from_slice(&(2026u16).to_be_bytes()); // year
        sec4[36] = 12; // month
        sec4[37] = 19; // day
        sec4[38] = end_hour;
        sec4[41] = 1; // n time ranges
        sec4[46] = 1; // Accumulation
        sec4[48] = 1; // Hour
        sec4[49..53].copy_from_slice(&stat_range_hours.to_be_bytes());

        let total_len = (16 + sec4.len() + 4) as u64;
        let mut msg = Vec::with_capacity(total_len as usize);
        msg.extend_from_slice(b"GRIB");
        msg.extend_from_slice(&[0, 0, 0, 2]);
        msg.extend_from_slice(&total_len.to_be_bytes());
        msg.extend_from_slice(&sec4);
        msg.extend_from_slice(b"7777");
        msg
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
    fn collect_all_section4_octets_reads_each_submessage_independently() {
        let mut combined = make_synthetic_grib2_message(3, 9); // submsg 0: 3-hr interval ending 09Z
        combined.extend_from_slice(&make_synthetic_grib2_message(6, 12)); // submsg 1: 6-hr interval ending 12Z

        let sec4s = collect_all_section4_octets(&combined);
        assert_eq!(sec4s.len(), 2);

        let parsed0 = parse_template_4_8(sec4s[0]);
        let parsed1 = parse_template_4_8(sec4s[1]);

        assert_eq!(parsed0.3, Some(9)); // end_hour = 9
        assert_eq!(parsed0.9, Some(3)); // stat_time_range_length = 3h
        assert_eq!(parsed1.3, Some(12)); // end_hour = 12
        assert_eq!(parsed1.9, Some(6)); // stat_time_range_length = 6h
    }
}
