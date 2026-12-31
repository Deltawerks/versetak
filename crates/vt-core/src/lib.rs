//! VerseTAK core: the status model and the reducer that folds telemetry and
//! log input into one status record per player. Pure: no I/O, no clock, no network.

mod alarms;
pub mod input;
pub mod model;
pub mod reducer;
mod rounding;
mod state_map;

pub use input::{
    ContractDetails, ContractReport, GameEvent, Gauge, Input, LogEvent, QuantumReport,
    TelemetryFrame, VehicleReport,
};
pub use model::{
    AlarmLevel, Alarms, Contract, ContractEnd, ControlledVehicle, Countermeasures, CrewRole,
    DropReadings, EndedContract, Gear, Injury, Locomotion, MasterMode, OperatorMode, OutOfGame,
    PlayerState, QuantumState, Severity, Status, VehicleKind,
};
pub use reducer::Reducer;
