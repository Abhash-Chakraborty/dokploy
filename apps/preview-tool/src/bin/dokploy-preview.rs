use std::path::{Path, PathBuf};
use std::process::ExitCode;

use image::imageops::FilterType;
use image::{DynamicImage, RgbaImage};

const USAGE: &str = "usage: dokploy-preview <input.png> <out-dir> <name> [--width N] [--thumb N] [--previous thumb.webp]";

struct Args {
    input: PathBuf,
    out_dir: PathBuf,
    name: String,
    width: u32,
    thumb: u32,
    previous: Option<PathBuf>,
}

fn parse_args() -> Result<Args, String> {
    let mut positional = Vec::new();
    let mut width = 1440;
    let mut thumb = 480;
    let mut previous = None;
    let mut it = std::env::args().skip(1);
    while let Some(arg) = it.next() {
        let mut value = |flag: &str| it.next().ok_or(format!("{flag} needs a value"));
        match arg.as_str() {
            "--width" => width = value("--width")?.parse().map_err(|_| "--width must be a number")?,
            "--thumb" => thumb = value("--thumb")?.parse().map_err(|_| "--thumb must be a number")?,
            "--previous" => previous = Some(PathBuf::from(value("--previous")?)),
            "-h" | "--help" => return Err(USAGE.into()),
            _ => positional.push(arg),
        }
    }
    let [input, out_dir, name] = <[String; 3]>::try_from(positional).map_err(|_| USAGE.to_string())?;
    if name.is_empty() || name.contains(['/', '\\']) || name.starts_with('.') {
        return Err("name must be a plain file name".into());
    }
    Ok(Args { input: input.into(), out_dir: out_dir.into(), name, width, thumb, previous })
}

fn fit_width(image: &DynamicImage, width: u32) -> RgbaImage {
    let rgba = image.to_rgba8();
    if rgba.width() <= width {
        return rgba;
    }
    let height = (u64::from(rgba.height()) * u64::from(width) / u64::from(rgba.width())).max(1) as u32;
    image::imageops::resize(&rgba, width, height, FilterType::CatmullRom)
}

fn encode(rgba: &RgbaImage, quality: f32) -> Vec<u8> {
    webp::Encoder::from_rgba(rgba.as_raw(), rgba.width(), rgba.height())
        .encode(quality)
        .to_vec()
}

/// Share of pixels whose largest channel moved by more than the threshold, in percent.
/// Both sides are decoded thumbnails, so an unchanged page compares equal despite lossy encoding.
fn changed_percent(current: &RgbaImage, previous: &RgbaImage) -> f64 {
    let previous = if previous.dimensions() == current.dimensions() {
        previous.clone()
    } else {
        image::imageops::resize(previous, current.width(), current.height(), FilterType::Triangle)
    };
    let total = current.pixels().len().max(1);
    let changed = current
        .pixels()
        .zip(previous.pixels())
        .filter(|(a, b)| a.0[..3].iter().zip(&b.0[..3]).any(|(x, y)| x.abs_diff(*y) > 32))
        .count();
    (changed as f64 * 1000.0 / total as f64).round() / 10.0
}

fn write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    std::fs::write(path, bytes).map_err(|e| format!("cannot write {}: {e}", path.display()))
}

fn run(args: Args) -> Result<String, String> {
    let source = image::open(&args.input).map_err(|e| format!("cannot read {}: {e}", args.input.display()))?;
    std::fs::create_dir_all(&args.out_dir).map_err(|e| format!("cannot create {}: {e}", args.out_dir.display()))?;

    let full = fit_width(&source, args.width);
    let full_bytes = encode(&full, 78.0);
    let thumb = fit_width(&source, args.thumb);
    let thumb_bytes = encode(&thumb, 72.0);

    write(&args.out_dir.join(format!("{}.webp", args.name)), &full_bytes)?;
    write(&args.out_dir.join(format!("{}-thumb.webp", args.name)), &thumb_bytes)?;

    let diff = match &args.previous {
        Some(previous) if previous.exists() => {
            let previous = image::open(previous).map_err(|e| format!("cannot read {}: {e}", previous.display()))?;
            let current = image::load_from_memory(&thumb_bytes).map_err(|e| format!("cannot decode thumbnail: {e}"))?;
            format!("{}", changed_percent(&current.to_rgba8(), &previous.to_rgba8()))
        }
        _ => "null".into(),
    };

    Ok(format!(
        "{{\"width\":{},\"height\":{},\"bytes\":{},\"thumbBytes\":{},\"diff\":{}}}",
        full.width(),
        full.height(),
        full_bytes.len(),
        thumb_bytes.len(),
        diff
    ))
}

fn main() -> ExitCode {
    match parse_args().and_then(run) {
        Ok(json) => {
            println!("{json}");
            ExitCode::SUCCESS
        }
        Err(message) => {
            eprintln!("{message}");
            ExitCode::from(2)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    #[test]
    fn identical_images_report_no_change() {
        let a = RgbaImage::from_pixel(40, 20, Rgba([200, 10, 10, 255]));
        assert_eq!(changed_percent(&a, &a), 0.0);
    }

    #[test]
    fn half_changed_reports_fifty_percent() {
        let a = RgbaImage::from_pixel(40, 20, Rgba([0, 0, 0, 255]));
        let mut b = a.clone();
        for x in 0..20 {
            for y in 0..20 {
                b.put_pixel(x, y, Rgba([255, 255, 255, 255]));
            }
        }
        assert_eq!(changed_percent(&a, &b), 50.0);
    }

    #[test]
    fn small_noise_is_ignored() {
        let a = RgbaImage::from_pixel(10, 10, Rgba([100, 100, 100, 255]));
        let b = RgbaImage::from_pixel(10, 10, Rgba([110, 95, 120, 255]));
        assert_eq!(changed_percent(&a, &b), 0.0);
    }

    #[test]
    fn wide_images_are_scaled_to_width() {
        let wide = DynamicImage::ImageRgba8(RgbaImage::new(2880, 1800));
        let out = fit_width(&wide, 1440);
        assert_eq!(out.dimensions(), (1440, 900));
    }
}
