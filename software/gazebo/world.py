"""Generate a standalone Harmonic world. Dimensions in metres."""
from math import pi
import os
import json
from pathlib import Path
from itertools import groupby

RADIUS, TRACK = .03425, .180
LASER = '-0.0665 0 0.15775 0 0 -1.53589'


def shape(geometry, color='.25 .55 .8', friction=.85):
    g = f'<geometry>{geometry}</geometry>'
    return f'''<collision name="contact">{g}<surface><friction><ode>
      <mu>{friction}</mu><mu2>{friction}</mu2></ode></friction></surface></collision>
      <visual name="skin">{g}<material><diffuse>{color} 1</diffuse></material></visual>'''


def box(size, color):
    return shape(f'<box><size>{size}</size></box>', color)


def obstacle(name, x, y, length, width, height=.65, z=None):
    return f'''<model name="{name}"><static>true</static>
      <pose>{x} {y} {height/2 if z is None else z} 0 0 0</pose><link name="solid">
      {box(f'{length} {width} {height}', '.65 .65 .65')}</link></model>'''


def wheel(side, sign):
    tire = shape(f'<cylinder><radius>{RADIUS}</radius><length>.019</length></cylinder>', '.08 .08 .08')
    return f'''<link name="{side}"><pose>0 {sign*TRACK/2} {RADIUS} {-pi/2} 0 0</pose>
      <inertial><mass>.08</mass><inertia><ixx>.000026</ixx><iyy>.000026</iyy><izz>.000047</izz></inertia></inertial>
      {tire}</link><joint name="{side}_joint" type="revolute"><parent>base_link</parent>
      <child>{side}</child><axis><xyz>0 0 1</xyz></axis></joint>'''


def rectangles(grid):
    """Merge identical occupied runs across consecutive rows, without filling gaps."""
    w = grid['width']
    active = {}
    for y in range(grid['height'] + 1):
        cells = grid['cells'][y*w:(y+1)*w]
        runs = {}
        for occupied, group in groupby(enumerate(cells), lambda pair: pair[1] >= 50):
            if occupied:
                xs = [x for x, _ in group]
                key = xs[0], xs[-1]+1
                runs[key] = active.pop(key, y)
        for (left, right), bottom in active.items():
            yield left, bottom, right-left, y-bottom
        active = runs


def ground_floor():
    path = Path(__file__).resolve().parents[2] / 'backups/maps/Erdgeschoss_v1.json'
    data = json.loads(path.read_text(encoding='utf-8'))
    g = data['grid']
    r, origin = g['resolution'], g['origin']
    x, y = origin['x'], origin['y']
    w, h = g['width']*r, g['height']*r
    start = next(a['arrival'] for a in data['annotations'] if a['name'] == 'Büro')
    parts = [obstacle('floor', x+w/2, y+h/2, w, h, .1, -.05),
             '<model name="Erdgeschoss_v1"><static>true</static><link name="raster">']
    for i, (u, v, du, dv) in enumerate(rectangles(g)):
        geom = (f'<pose>{x+(u+du/2)*r} {y+(v+dv/2)*r} .325 0 0 0</pose>'
                f'<geometry><box><size>{du*r} {dv*r} .65</size></box></geometry>')
        parts.append(f'<collision name="c{i}">{geom}</collision><visual name="v{i}">{geom}</visual>')
    parts.append('</link></model>')
    return ''.join(parts), f"{start['x']} {start['y']} .001 0 0 {start['heading']}"


def world():
    room = ''.join(obstacle(*args) for args in [
        ('floor', 0, 0, 6.2, 4.2, .1, -.05), ('north', 0, 2, 6, .1),
        ('south', 0, -2, 6, .1), ('west', -3, 0, .1, 4), ('east', 3, 0, .1, 4),
        ('partition_a', 0, 1.2, .1, 1.6), ('partition_b', 0, -1.2, .1, 1.6),
        ('sofa', 1.5, 1.4, 1.8, .7), ('cabinet', -1, -1.5, 1, .6)])
    spawn = '-2 0 .001 0 0 0'
    layout = os.getenv('XPLORER_WORLD', 'flat')
    if layout == 'Erdgeschoss_v1':
        room, spawn = ground_floor()
    elif layout != 'flat':
        raise ValueError(f'Unknown XPLORER_WORLD: {layout}')
    walker = ''
    if os.getenv('XPLORER_CROSSING') == '1':
        if layout != 'Erdgeschoss_v1':
            raise ValueError('Crossing requires Erdgeschoss_v1')
        case = json.loads(Path(__file__).with_name('crossing.json').read_text())
        x, y, yaw = case['axle']
        spawn = f'{x} {y} .001 0 0 {yaw}'
        x, y = case['walker']
        radius = case['radius']
        body = shape(f'<cylinder><radius>{radius}</radius><length>1.7</length></cylinder>', '.9 .4 .1')
        walker = f'''<model name="walker"><pose>{x} {y} .86 0 0 0</pose>
          <link name="body"><gravity>false</gravity><inertial><mass>75</mass></inertial>{body}</link>
          <plugin filename="gz-sim-velocity-control-system" name="gz::sim::systems::VelocityControl">
          <topic>/walker</topic></plugin></model>'''
    factor = float(os.getenv('XPLORER_SIM_RATE', '1'))
    if not 0 < factor <= 1:
        raise ValueError('XPLORER_SIM_RATE must be in (0, 1]')
    return f'''<sdf version="1.10"><world name="flat">
      <physics name="flat_physics" type="ignored"><max_step_size>0.001</max_step_size>
      <real_time_factor>{factor}</real_time_factor></physics>
      <plugin filename="gz-sim-physics-system" name="gz::sim::systems::Physics"/>
      <plugin filename="gz-sim-scene-broadcaster-system" name="gz::sim::systems::SceneBroadcaster"/>
      <plugin filename="gz-sim-sensors-system" name="gz::sim::systems::Sensors"><render_engine>ogre2</render_engine></plugin>
      <plugin filename="gz-sim-imu-system" name="gz::sim::systems::Imu"/>
      <light name="sun" type="directional"><direction>0.3 0.2 -1</direction><diffuse>1 1 1 1</diffuse></light>
      {room}<model name="xplorer"><pose>{spawn}</pose>
      <link name="base_link"><inertial><pose>-.045 0 .08 0 0 0</pose><mass>2</mass>
      <inertia><ixx>.007</ixx><iyy>.012</iyy><izz>.014</izz></inertia></inertial>
      <collision name="body"><pose>-.045 0 .085 0 0 0</pose><geometry><box><size>.24 .15 .12</size></box></geometry></collision>
      <visual name="body_visual"><pose>-.045 0 .085 0 0 0</pose><geometry><box><size>.24 .15 .12</size></box></geometry></visual>
      <collision name="skid"><pose>-.13 0 .015 0 0 0</pose><geometry><sphere><radius>.015</radius></sphere></geometry>
      <surface><friction><ode><mu>.01</mu><mu2>.01</mu2></ode></friction></surface></collision>
      <sensor name="imu" type="imu"><topic>/imu</topic><update_rate>100</update_rate><gz_frame_id>base_link</gz_frame_id></sensor>
      <sensor name="ld19" type="gpu_lidar"><pose>{LASER}</pose><topic>/mapping_scan</topic><gz_frame_id>laser</gz_frame_id>
      <update_rate>10</update_rate><lidar><scan><horizontal><samples>450</samples><resolution>1</resolution>
      <min_angle>{-pi}</min_angle><max_angle>{pi}</max_angle></horizontal></scan>
      <range><min>.05</min><max>8</max><resolution>.005</resolution></range>
      <noise><type>gaussian</type><mean>0</mean><stddev>.01</stddev></noise></lidar></sensor></link>
      {wheel('left', 1)}{wheel('right', -1)}
      <plugin filename="gz-sim-diff-drive-system" name="gz::sim::systems::DiffDrive">
      <left_joint>left_joint</left_joint><right_joint>right_joint</right_joint>
      <wheel_separation>{TRACK}</wheel_separation><wheel_radius>{RADIUS}</wheel_radius>
      <topic>/cmd_vel</topic><odom_topic>/odom</odom_topic><tf_topic>/tf</tf_topic>
      <frame_id>odom</frame_id><child_frame_id>base_link</child_frame_id><odom_publish_frequency>50</odom_publish_frequency>
      <max_linear_velocity>.34</max_linear_velocity><max_angular_velocity>2</max_angular_velocity>
      </plugin></model>{walker}</world></sdf>'''


if __name__ == '__main__':
    print(world())
