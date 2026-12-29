from dataclasses import dataclass
from typing import Dict


@dataclass
class Upgrade:
    name: str
    description: str
    cost: float
    multiplier: float
    upgrade_type: str  # 'speed' or 'production'
    resource: str
    purchased: bool = False


# Each resource's upgrades: (type, multiplier, cost as a multiple of the resource's base upgrade cost)
UPGRADE_STEPS = {
    "speed_2x": ("speed", 2.0, 1.0),
    "speed_3x": ("speed", 3.0, 3.0),
    "speed_5x": ("speed", 5.0, 10.0),
    "prod_2x": ("production", 2.0, 0.3),
    "prod_5x": ("production", 5.0, 6.0),
}

# Each resource's base upgrade cost and its upgrade names, in UPGRADE_STEPS order. Base costs grow faster than
# production, so later tiers take longer.
RESOURCE_UPGRADES = {
    "cultists": (50, ("Chants of R'lyeh", "Nyarlathotep's Blessing", "Time Fracture Ritual",
                      "Blood Sacrifice Pact", "Elder God's Awakening")),
    "ancient_tomes": (600, ("Accelerated Translation", "Mind-Bending Reading", "Aklo Language Mastery",
                            "Necronomicon Insights", "Pnakotic Manuscripts")),
    "eldritch_artifacts": (4000, ("Resonating Crystals", "Non-Euclidean Crafting", "Y'ha-nthlei Forging",
                                  "Shub-Niggurath's Touch", "Elder Thing Technology")),
    "sacrifices": (30000, ("Efficient Bloodletting", "Mass Ceremony", "Grand Harvest",
                           "Willing Offerings", "Heart of Darkness")),
    "dark_rituals": (150000, ("Synchronized Chanting", "Moonless Night Rites", "Reality-Rending Ritual",
                              "Blood Moon Ceremony", "Yog-Sothoth's Gate")),
    "cosmic_energy": (800000, ("Star Alignment", "Void Channeling", "Azathoth's Dance",
                               "Dark Matter Infusion", "Stellar Obliteration")),
    "elder_signs": (5000000, ("Swift Carving", "Reality Etching", "Timeless Inscription",
                              "Deep Carvings", "Elder Seal Mastery")),
    "dimensional_gates": (25000000, ("Spatial Warping", "Void Tunneling", "Quantum Tunneling",
                                     "Gate Expansion", "Reality Breach")),
    "star_spawn": (120000000, ("Rapid Incubation", "Accelerated Growth", "Temporal Gestation",
                               "Enhanced Breeding", "Perfect Specimens")),
    "great_old_ones": (250000000, ("Dreams of Madness", "Cosmic Awakening", "Reality Consumption",
                                   "World Reshaping", "Universal Horror")),
}


def new_upgrades(resources: Dict) -> Dict[str, Upgrade]:
    """Every upgrade for a world's resources, before any difficulty scaling"""
    upgrades = {}
    for resource in resources.values():
        base_cost, names = RESOURCE_UPGRADES[resource.key]
        for (step, (upgrade_type, multiplier, cost_factor)), name in zip(UPGRADE_STEPS.items(), names, strict=True):
            description = f"{multiplier:g}x {upgrade_type.title()} for {resource.name}"
            upgrades[f"{resource.key}_{step}"] = Upgrade(name, description, base_cost * cost_factor, multiplier,
                                                         upgrade_type, resource.key)
    return upgrades