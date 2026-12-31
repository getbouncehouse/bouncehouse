//! Optional Windows metadata for the toolbar. Only XInput supplies gameplay input.
use bounce_input::{PadId, PadSummary};
use sha2::{Digest, Sha256};
use windows::Gaming::Input::RawGameController;
use windows::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};
use windows_core::{PCSTR, w};

type Model = (u16, u16);

fn model(slot: u32) -> Option<Model> {
    // XInput 1.4's optional extended capabilities (also used by SDL). gilrs
    // holds the DLL open while reading. Keep the ordinary reader if absent.
    type Caps = unsafe extern "system" fn(u32, u32, u32, *mut u32) -> u32;
    let mut data = [0u32; 32];
    unsafe {
        let dll = GetModuleHandleW(w!("xinput1_4.dll")).ok()?;
        let address = GetProcAddress(dll, PCSTR(108usize as *const u8))?;
        let caps: Caps = std::mem::transmute(address);
        if caps(1, slot, 0, data.as_mut_ptr()) != 0 {
            return None;
        }
    }
    // Two little-endian WORDs after XINPUT_CAPABILITIES.
    Some((data[5] as u16, (data[5] >> 16) as u16))
}

fn devices() -> Vec<(Model, String)> {
    let Ok(list) = RawGameController::RawGameControllers() else { return vec![] };
    (0..list.Size().unwrap_or(0)).filter_map(|i| {
        let pad = list.GetAt(i).ok()?;
        let model = (pad.HardwareVendorId().ok()?, pad.HardwareProductId().ok()?);
        let id = pad.NonRoamableId().ok()?.to_string();
        if id.is_empty() { return None; }
        let hash = Sha256::digest(id.as_bytes());
        let key = hash[..12].iter().map(|b| format!("{b:02X}")).collect();
        Some((model, key))
    }).collect()
}

fn key(slot: u32, model: Model, slots: &[Model], raw: &[(Model, String)]) -> String {
    let (vendor, product) = model;
    // A wired Xbox pad may expose the XInput HID interface's product ID
    // instead of the composite device's. Never pair two candidates by order.
    let compatible = |input: Model, device: Model| {
        input == device || (input == (0x045e, 0x02ff) && device == (0x045e, 0x0b12))
    };
    let mut matches = raw.iter().filter(|(m, _)| compatible(model, *m));
    // The 360 receiver reports product zero. Its IDs describe receiver
    // positions, and enumeration order cannot pair them with XInput slots.
    if vendor != 0 && product != 0
        && let Some(&(device, ref id)) = matches.next()
        && matches.next().is_none()
        && slots.iter().filter(|m| compatible(**m, device)).count() == 1
    {
        let (vendor, product) = device;
        return format!("device-{vendor:04x}-{product:04x}-{id}");
    }
    format!("slot-{vendor:04x}-{product:04x}-{slot}")
}

pub fn identify(pads: &[PadSummary]) -> Vec<(PadId, String)> {
    let slots: Vec<_> = pads.iter().map(|p| model(p.id.0).unwrap_or_default()).collect();
    let raw = devices();
    pads.iter().zip(&slots).map(|(p, &m)| (p.id, key(p.id.0, m, &slots, &raw))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires connected Windows controllers"]
    fn inspect_connected_slots() {
        let gilrs = gilrs::Gilrs::new().unwrap();
        let slots: Vec<_> = gilrs.gamepads().map(|(id, _)| usize::from(id) as u32).collect();
        let models: Vec<_> = slots.iter().map(|&slot| model(slot).unwrap()).collect();
        let _ = devices();
        std::thread::sleep(std::time::Duration::from_secs(2));
        let raw = devices();
        assert!(!slots.is_empty());
        for (slot, &m) in slots.iter().zip(&models) {
            println!("slot {slot} {}", key(*slot, m, &models, &raw));
        }
    }

    #[test]
    fn wired_xbox_uses_the_usb_model_only_when_unambiguous() {
        let hid = (0x045e, 0x02ff);
        let usb = (0x045e, 0x0b12);
        let bt = (0x045e, 0x0b13);
        let receiver = (0x045e, 0);
        let raw = [(usb, "wired".into()), (bt, "wireless".into()), (receiver, "slot".into())];
        assert_eq!(key(0, hid, &[hid, receiver, bt], &raw), "device-045e-0b12-wired");
        assert_eq!(key(0, hid, &[hid, usb], &raw), "slot-045e-02ff-0");
        assert_eq!(key(0, hid, &[hid], &raw[1..]), "slot-045e-02ff-0");
        assert_eq!(key(0, hid, &[hid], &[raw[0].clone(), raw[0].clone()]), "slot-045e-02ff-0");
    }

    #[test]
    fn unique_models_follow_the_device_and_ambiguous_ones_use_slots() {
        let bt = (0x045e, 0x0b13);
        let receiver = (0x045e, 0);
        let raw = [(bt, "abc".into()), (receiver, "def".into())];
        assert_eq!(key(2, bt, &[bt], &raw), key(0, bt, &[bt], &raw));
        assert_ne!(key(0, receiver, &[receiver], &raw), key(1, receiver, &[receiver], &raw));
        assert_eq!(key(1, bt, &[bt, bt], &raw), "slot-045e-0b13-1");
        assert_eq!(key(1, bt, &[bt], &[]), "slot-045e-0b13-1");
    }
}
