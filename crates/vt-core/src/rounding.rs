//! Rounds raw readings to what a board shows, so that a status changes only when a value someone
//! would see changes. A reading that is not a usable number is `None`.

use crate::input::Gauge;

const RADIATION_MAX: f32 = 1_000_000.0;

/// A gauge as a ratio of its max, 0..=1; `None` when it has no usable max, as when the game has not
/// filled it in.
pub(crate) fn ratio(gauge: &Gauge) -> Option<f32> {
    (gauge.current.is_finite() && gauge.max.is_finite() && gauge.max > 0.0)
        .then(|| (gauge.current / gauge.max).clamp(0.0, 1.0))
}

/// Whole percent of a ratio, 0..=100.
pub(crate) fn whole_percent(ratio: f32) -> Option<u8> {
    ratio
        .is_finite()
        .then(|| (ratio * 100.0).round().clamp(0.0, 100.0) as u8)
}

/// Percent of a ratio in steps of 5, rounded down, 0..=100.
pub(crate) fn percent_by_five(ratio: f32) -> Option<u8> {
    /// Keeps an exact step whose ratio is stored a hair too low, such as 0.7, on that step.
    const SLACK: f32 = 1e-4;
    ratio.is_finite().then(|| {
        let percent = (ratio * 100.0 + SLACK).clamp(0.0, 100.0);
        (percent / 5.0).floor() as u8 * 5
    })
}

/// Body temperature in degrees Celsius to the nearest 0.5, 0..=100.
pub(crate) fn half_degrees(gauge: &Gauge) -> Option<f32> {
    // Without a max the gauge is not filled in, and its 0 degrees mean nothing.
    ratio(gauge)?;
    Some(((gauge.current * 2.0).round() / 2.0).clamp(0.0, 100.0))
}

/// A radiation rate to two significant digits, at most 1,000,000; `None` unless above 0.
pub(crate) fn radiation(rate: f32) -> Option<f32> {
    if !rate.is_finite() || rate <= 0.0 {
        return None;
    }
    // Going through decimal text gives the number closest to the two digits.
    let rounded: f32 = format!("{rate:.1e}").parse().ok()?;
    (rounded > 0.0).then(|| rounded.min(RADIATION_MAX))
}

/// The temperature outside in whole degrees Celsius, -300..=2000.
pub(crate) fn outside_degrees(celsius: f32) -> Option<i16> {
    celsius
        .is_finite()
        .then(|| celsius.round().clamp(-300.0, 2000.0) as i16)
}

/// To one decimal, 0..=`max`.
pub(crate) fn tenths(value: f32, max: f32) -> Option<f32> {
    // Adding 0 makes a -0 a plain one.
    value
        .is_finite()
        .then(|| ((value * 10.0).round() / 10.0).clamp(0.0, max) + 0.0)
}

/// Whole frames per second, 0..=500.
pub(crate) fn whole_fps(fps: f32) -> Option<u16> {
    fps.is_finite()
        .then(|| fps.round().clamp(0.0, 500.0) as u16)
}

/// Milliseconds to the nearest 10, 0..=5000.
pub(crate) fn ping(ms: f32) -> Option<u16> {
    ms.is_finite()
        .then(|| ((ms / 10.0).round() * 10.0).clamp(0.0, 5000.0) as u16)
}

/// Whole percent of each shield face. Empty unless there are 1, 2 or 4 of them, all usable: no
/// vehicle has another number.
pub(crate) fn shield_faces(ratios: &[f32]) -> Vec<u8> {
    if !matches!(ratios.len(), 1 | 2 | 4) {
        return Vec::new();
    }
    let faces: Option<Vec<u8>> = ratios.iter().map(|ratio| whole_percent(*ratio)).collect();
    faces.unwrap_or_default()
}
